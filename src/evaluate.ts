/**
 * Pariksh Yantra - Automated Answer Sheet Evaluation Script
 * 
 * This script:
 * 1. Fetches exams with status "evaluating" from Firestore
 * 2. Downloads question papers, answer keys, and answer sheets from Supabase
 * 3. Uses Gemini AI to evaluate each answer sheet
 * 4. Uploads evaluation reports to Supabase
 * 5. Updates sheet status in Firestore
 * 
 * Usage:
 *   npm run evaluate              - Evaluate all pending exams
 *   npm run evaluate:exam EXAM_ID - Evaluate specific exam
 */

import { db, supabase, SUPABASE_BUCKET, geminiModel, DOWNLOADS_DIR } from './config.js';
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'fs';
import { join } from 'path';

// Types
interface Exam {
    id: string;
    program: string;
    course: string;
    subject: string;
    semester: string;
    section: string;
    date: string;
    exam_status: string;
    question_paper?: string;
    question_paper_name?: string;
    answer_key?: string;
    teacherId: string;
}

interface Sheet {
    id: string;
    exam_id: string;
    answer_sheet_url: string;
    student_id: string;
    status: string;
    filename: string;
    evaluated_report_url?: string;
    score?: number;
    max_score?: number;
}

interface EvaluationResult {
    score: number;
    maxScore: number;
    feedback: string;
    breakdown: { question: string; marks: number; maxMarks: number; comment: string }[];
}

// ============================================================
// UTILITY FUNCTIONS
// ============================================================

function log(message: string, type: 'info' | 'success' | 'error' | 'warn' = 'info') {
    const prefix = {
        info: '📋',
        success: '✅',
        error: '❌',
        warn: '⚠️'
    };
    console.log(`${prefix[type]} ${message}`);
}

function ensureDir(dir: string) {
    if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
    }
}

// Extract file path from Supabase URL
function extractStoragePath(url: string): string | null {
    try {
        const urlObj = new URL(url);
        const pathMatch = urlObj.pathname.match(/\/storage\/v1\/object\/public\/[^/]+\/(.+)/);
        return pathMatch ? decodeURIComponent(pathMatch[1]) : null;
    } catch {
        return null;
    }
}

// ============================================================
// DOWNLOAD FUNCTIONS
// ============================================================

async function downloadFromSupabase(url: string, localPath: string): Promise<boolean> {
    try {
        const storagePath = extractStoragePath(url);
        if (!storagePath) {
            log(`Could not extract storage path from URL: ${url}`, 'error');
            return false;
        }

        const { data, error } = await supabase.storage
            .from(SUPABASE_BUCKET)
            .download(storagePath);

        if (error || !data) {
            log(`Failed to download: ${error?.message}`, 'error');
            return false;
        }

        const buffer = Buffer.from(await data.arrayBuffer());
        ensureDir(join(localPath, '..'));
        writeFileSync(localPath, buffer);
        log(`Downloaded: ${localPath}`, 'success');
        return true;
    } catch (err: any) {
        log(`Download error: ${err.message}`, 'error');
        return false;
    }
}

async function downloadExamFiles(exam: Exam, examDir: string): Promise<{
    questionPaper: string | null;
    answerKey: string | null;
}> {
    let questionPaper: string | null = null;
    let answerKey: string | null = null;

    // Download question paper
    if (exam.question_paper) {
        const qpPath = join(examDir, `question_paper_${exam.question_paper_name || 'qp.pdf'}`);
        if (await downloadFromSupabase(exam.question_paper, qpPath)) {
            questionPaper = qpPath;
        }
    }

    // Download answer key (if available)
    if (exam.answer_key) {
        const akPath = join(examDir, 'answer_key.pdf');
        if (await downloadFromSupabase(exam.answer_key, akPath)) {
            answerKey = akPath;
        }
    }

    return { questionPaper, answerKey };
}

async function downloadSheet(sheet: Sheet, sheetsDir: string): Promise<string | null> {
    const sheetPath = join(sheetsDir, sheet.filename || `${sheet.id}.pdf`);
    if (await downloadFromSupabase(sheet.answer_sheet_url, sheetPath)) {
        return sheetPath;
    }
    return null;
}

// ============================================================
// GEMINI AI EVALUATION
// ============================================================

async function evaluateWithGemini(
    questionPaperPath: string,
    answerKeyPath: string | null,
    answerSheetPath: string
): Promise<EvaluationResult> {
    try {
        // Read files as base64
        const questionPaper = readFileSync(questionPaperPath);
        const answerSheet = readFileSync(answerSheetPath);

        const parts: any[] = [];

        // Add question paper
        parts.push({
            inlineData: {
                mimeType: 'application/pdf',
                data: questionPaper.toString('base64')
            }
        });

        // Add answer key if available
        if (answerKeyPath && existsSync(answerKeyPath)) {
            const answerKey = readFileSync(answerKeyPath);
            parts.push({
                inlineData: {
                    mimeType: 'application/pdf',
                    data: answerKey.toString('base64')
                }
            });
        }

        // Add answer sheet
        parts.push({
            inlineData: {
                mimeType: 'application/pdf',
                data: answerSheet.toString('base64')
            }
        });

        // Add evaluation prompt
        const prompt = answerKeyPath
            ? `You are an exam evaluator. I'm providing you with:
1. A question paper (first PDF)
2. An answer key (second PDF)
3. A student's answer sheet (third PDF)

Please evaluate the student's answer sheet based on the question paper and answer key.

Respond in JSON format:
{
    "score": <total marks obtained>,
    "maxScore": <total maximum marks>,
    "feedback": "<brief overall feedback>",
    "breakdown": [
        {"question": "Q1", "marks": <marks>, "maxMarks": <max>, "comment": "<brief comment>"}
    ]
}`
            : `You are an exam evaluator. I'm providing you with:
1. A question paper (first PDF)
2. A student's answer sheet (second PDF)

Please evaluate the student's answer sheet based on the question paper. Use your best judgment for correctness.

Respond in JSON format:
{
    "score": <total marks obtained>,
    "maxScore": <total maximum marks>,
    "feedback": "<brief overall feedback>",
    "breakdown": [
        {"question": "Q1", "marks": <marks>, "maxMarks": <max>, "comment": "<brief comment>"}
    ]
}`;

        parts.push({ text: prompt });

        // Call Gemini API
        const result = await geminiModel.generateContent(parts);
        const response = result.response.text();

        // Parse JSON from response
        const jsonMatch = response.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
            throw new Error('Could not parse JSON from Gemini response');
        }

        const evaluation = JSON.parse(jsonMatch[0]) as EvaluationResult;
        return evaluation;

    } catch (err: any) {
        log(`Gemini evaluation error: ${err.message}`, 'error');
        // Return a default result on error
        return {
            score: 0,
            maxScore: 100,
            feedback: `Evaluation failed: ${err.message}`,
            breakdown: []
        };
    }
}

// ============================================================
// UPLOAD & UPDATE FUNCTIONS
// ============================================================

async function uploadEvaluationReport(
    examId: string,
    sheetId: string,
    evaluation: EvaluationResult
): Promise<string | null> {
    try {
        const reportPath = `${examId}/evaluated_reports/${sheetId}_report.json`;
        const reportContent = JSON.stringify(evaluation, null, 2);

        const { error } = await supabase.storage
            .from(SUPABASE_BUCKET)
            .upload(reportPath, new Blob([reportContent], { type: 'application/json' }), {
                cacheControl: '3600',
                upsert: true
            });

        if (error) {
            log(`Failed to upload report: ${error.message}`, 'error');
            return null;
        }

        const { data: urlData } = supabase.storage
            .from(SUPABASE_BUCKET)
            .getPublicUrl(reportPath);

        log(`Uploaded report: ${reportPath}`, 'success');
        return urlData.publicUrl;

    } catch (err: any) {
        log(`Upload error: ${err.message}`, 'error');
        return null;
    }
}

async function updateSheetStatus(
    sheetId: string,
    reportUrl: string,
    evaluation: EvaluationResult
): Promise<void> {
    try {
        await db.collection('sheets').doc(sheetId).update({
            evaluated_report_url: reportUrl,
            score: evaluation.score,
            max_score: evaluation.maxScore,
            feedback: evaluation.feedback,
            status: 'evaluated',
            evaluatedAt: new Date().toISOString()
        });
        log(`Updated sheet ${sheetId} status to "evaluated"`, 'success');
    } catch (err: any) {
        log(`Failed to update sheet status: ${err.message}`, 'error');
    }
}

// ============================================================
// MAIN PROCESSING FUNCTIONS
// ============================================================

async function fetchExamsToEvaluate(specificExamId?: string): Promise<Exam[]> {
    try {
        let query = db.collection('exams').where('exam_status', '==', 'evaluating');

        const snapshot = await query.get();
        let exams = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Exam));

        // Filter by specific exam ID if provided
        if (specificExamId) {
            exams = exams.filter(e => e.id === specificExamId);
        }

        return exams;
    } catch (err: any) {
        log(`Failed to fetch exams: ${err.message}`, 'error');
        return [];
    }
}

async function fetchSheetsForExam(examId: string): Promise<Sheet[]> {
    try {
        const snapshot = await db.collection('sheets')
            .where('exam_id', '==', examId)
            .where('status', '==', 'unevaluated')
            .get();

        return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Sheet));
    } catch (err: any) {
        log(`Failed to fetch sheets for exam ${examId}: ${err.message}`, 'error');
        return [];
    }
}

async function processExam(exam: Exam): Promise<void> {
    log(`\n${'='.repeat(60)}`);
    log(`Processing Exam: ${exam.id}`);
    log(`Subject: ${exam.subject} | Date: ${exam.date}`);
    log(`${'='.repeat(60)}`);

    // Create exam-specific directory
    const examDir = join(DOWNLOADS_DIR, exam.id);
    const sheetsDir = join(examDir, 'sheets');
    ensureDir(sheetsDir);

    // Check for question paper
    if (!exam.question_paper) {
        log('No question paper found for this exam. Skipping.', 'warn');
        return;
    }

    // Download exam files
    log('Downloading exam files...');
    const { questionPaper, answerKey } = await downloadExamFiles(exam, examDir);

    if (!questionPaper) {
        log('Failed to download question paper. Skipping exam.', 'error');
        return;
    }

    // Fetch unevaluated sheets
    const sheets = await fetchSheetsForExam(exam.id);
    log(`Found ${sheets.length} unevaluated sheets`);

    if (sheets.length === 0) {
        log('No sheets to evaluate.', 'info');
        return;
    }

    // Process each sheet
    let processed = 0;
    let failed = 0;

    for (const sheet of sheets) {
        log(`\n--- Evaluating Sheet: ${sheet.filename || sheet.id} ---`);

        // Download answer sheet
        const sheetPath = await downloadSheet(sheet, sheetsDir);
        if (!sheetPath) {
            log('Failed to download answer sheet. Skipping.', 'error');
            failed++;
            continue;
        }

        // Evaluate with Gemini
        log('Calling Gemini AI for evaluation...');
        const evaluation = await evaluateWithGemini(questionPaper, answerKey, sheetPath);
        log(`Score: ${evaluation.score}/${evaluation.maxScore}`, 'success');

        // Upload evaluation report
        const reportUrl = await uploadEvaluationReport(exam.id, sheet.id, evaluation);
        if (!reportUrl) {
            log('Failed to upload evaluation report.', 'error');
            failed++;
            continue;
        }

        // Update sheet in Firestore
        await updateSheetStatus(sheet.id, reportUrl, evaluation);
        processed++;
    }

    log(`\n--- Exam ${exam.id} Complete ---`);
    log(`Processed: ${processed} | Failed: ${failed}`);
}

// ============================================================
// MAIN ENTRY POINT
// ============================================================

async function main() {
    log('\n🎓 Pariksh Yantra - Answer Sheet Evaluation Script');
    log('='.repeat(50));

    // Check for specific exam ID from command line
    const args = process.argv.slice(2);
    const examIdIndex = args.indexOf('--examId');
    const specificExamId = examIdIndex !== -1 ? args[examIdIndex + 1] : undefined;

    if (specificExamId) {
        log(`Evaluating specific exam: ${specificExamId}`);
    } else {
        log('Evaluating all exams with status "evaluating"');
    }

    // Fetch exams to evaluate
    const exams = await fetchExamsToEvaluate(specificExamId);
    log(`Found ${exams.length} exam(s) to evaluate`);

    if (exams.length === 0) {
        log('No exams found with status "evaluating".', 'warn');
        log('Make sure to set exam status to "evaluating" before running this script.', 'info');
        return;
    }

    // Process each exam
    for (const exam of exams) {
        await processExam(exam);
    }

    log('\n✨ Evaluation complete!');
}

// Run the script
main().catch(err => {
    log(`Fatal error: ${err.message}`, 'error');
    process.exit(1);
});
