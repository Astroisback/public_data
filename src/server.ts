/**
 * Pariksh Yantra - HTTP API Server for Evaluation
 * 
 * Production-ready server with:
 * - Health check endpoint
 * - Manual evaluation trigger
 * - Exam-specific evaluation
 * - Status monitoring
 * 
 * Endpoints:
 *   GET  /health          - Health check
 *   GET  /status          - Current evaluation status
 *   POST /evaluate        - Trigger evaluation for all pending exams
 *   POST /evaluate/:examId - Trigger evaluation for specific exam
 */

import express, { Request, Response } from 'express';
import { db, supabase, geminiModel, SUPABASE_BUCKET, DOWNLOADS_DIR } from './config.js';
import logger from './logger.js';
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'fs';
import { join } from 'path';

const app = express();
const PORT = process.env.PORT || 3001;

// Middleware
app.use(express.json());

// Request logging
app.use((req, res, next) => {
    logger.info(`${req.method} ${req.path}`, { ip: req.ip });
    next();
});

// ============================================================
// TYPES
// ============================================================

interface Exam {
    id: string;
    program: string;
    course: string;
    subject: string;
    semester: string;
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
}

interface EvaluationResult {
    score: number;
    maxScore: number;
    feedback: string;
    breakdown: any[];
}

// Global state
let isEvaluating = false;
let currentExamId: string | null = null;
let evaluationStats = {
    lastRun: null as string | null,
    examsProcessed: 0,
    sheetsEvaluated: 0,
    errors: 0
};

// ============================================================
// UTILITY FUNCTIONS
// ============================================================

function ensureDir(dir: string) {
    if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
    }
}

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
            logger.error('Could not extract storage path', { url });
            return false;
        }

        const { data, error } = await supabase.storage
            .from(SUPABASE_BUCKET)
            .download(storagePath);

        if (error || !data) {
            logger.error('Download failed', { error: error?.message, path: storagePath });
            return false;
        }

        const buffer = Buffer.from(await data.arrayBuffer());
        ensureDir(join(localPath, '..'));
        writeFileSync(localPath, buffer);
        logger.debug('Downloaded file', { path: localPath });
        return true;
    } catch (err: any) {
        logger.error('Download error', { error: err.message });
        return false;
    }
}

async function downloadExamFiles(exam: Exam, examDir: string): Promise<{
    questionPaper: string | null;
    answerKey: string | null;
}> {
    let questionPaper: string | null = null;
    let answerKey: string | null = null;

    if (exam.question_paper) {
        const qpPath = join(examDir, `question_paper_${exam.question_paper_name || 'qp.pdf'}`);
        if (await downloadFromSupabase(exam.question_paper, qpPath)) {
            questionPaper = qpPath;
        }
    }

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
// GEMINI EVALUATION
// ============================================================

async function evaluateWithGemini(
    questionPaperPath: string,
    answerKeyPath: string | null,
    answerSheetPath: string
): Promise<EvaluationResult> {
    try {
        const questionPaper = readFileSync(questionPaperPath);
        const answerSheet = readFileSync(answerSheetPath);

        const parts: any[] = [];

        parts.push({
            inlineData: {
                mimeType: 'application/pdf',
                data: questionPaper.toString('base64')
            }
        });

        if (answerKeyPath && existsSync(answerKeyPath)) {
            const answerKey = readFileSync(answerKeyPath);
            parts.push({
                inlineData: {
                    mimeType: 'application/pdf',
                    data: answerKey.toString('base64')
                }
            });
        }

        parts.push({
            inlineData: {
                mimeType: 'application/pdf',
                data: answerSheet.toString('base64')
            }
        });

        const prompt = answerKeyPath
            ? `You are an exam evaluator. I'm providing you with:
1. A question paper (first PDF)
2. An answer key (second PDF)
3. A student's answer sheet (third PDF)

Evaluate the student's answer sheet based on the question paper and answer key.

Respond in JSON format:
{
    "score": <total marks obtained>,
    "maxScore": <total maximum marks>,
    "feedback": "<brief overall feedback>",
    "breakdown": [{"question": "Q1", "marks": <marks>, "maxMarks": <max>, "comment": "<brief>"}]
}`
            : `You are an exam evaluator. I'm providing you with:
1. A question paper (first PDF)
2. A student's answer sheet (second PDF)

Evaluate the student's answer sheet based on the question paper.

Respond in JSON format:
{
    "score": <total marks obtained>,
    "maxScore": <total maximum marks>,
    "feedback": "<brief overall feedback>",
    "breakdown": [{"question": "Q1", "marks": <marks>, "maxMarks": <max>, "comment": "<brief>"}]
}`;

        parts.push({ text: prompt });

        const result = await geminiModel.generateContent(parts);
        const response = result.response.text();

        const jsonMatch = response.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
            throw new Error('Could not parse JSON from Gemini response');
        }

        return JSON.parse(jsonMatch[0]) as EvaluationResult;

    } catch (err: any) {
        logger.error('Gemini evaluation error', { error: err.message });
        return {
            score: 0,
            maxScore: 100,
            feedback: `Evaluation failed: ${err.message}`,
            breakdown: []
        };
    }
}

// ============================================================
// UPLOAD & UPDATE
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
            logger.error('Upload report failed', { error: error.message });
            return null;
        }

        const { data: urlData } = supabase.storage
            .from(SUPABASE_BUCKET)
            .getPublicUrl(reportPath);

        return urlData.publicUrl;
    } catch (err: any) {
        logger.error('Upload error', { error: err.message });
        return null;
    }
}

async function updateSheetStatus(
    sheetId: string,
    reportUrl: string,
    evaluation: EvaluationResult
): Promise<void> {
    await db.collection('sheets').doc(sheetId).update({
        evaluated_report_url: reportUrl,
        score: evaluation.score,
        max_score: evaluation.maxScore,
        feedback: evaluation.feedback,
        status: 'evaluated',
        evaluatedAt: new Date().toISOString()
    });
}

// ============================================================
// MAIN EVALUATION LOGIC
// ============================================================

async function processExam(exam: Exam): Promise<{ processed: number; failed: number }> {
    logger.info('Processing exam', { examId: exam.id, subject: exam.subject });
    currentExamId = exam.id;

    const examDir = join(DOWNLOADS_DIR, exam.id);
    const sheetsDir = join(examDir, 'sheets');
    ensureDir(sheetsDir);

    if (!exam.question_paper) {
        logger.warn('No question paper found', { examId: exam.id });
        return { processed: 0, failed: 0 };
    }

    const { questionPaper, answerKey } = await downloadExamFiles(exam, examDir);
    if (!questionPaper) {
        logger.error('Failed to download question paper', { examId: exam.id });
        return { processed: 0, failed: 0 };
    }

    // Fetch unevaluated sheets
    const snapshot = await db.collection('sheets')
        .where('exam_id', '==', exam.id)
        .where('status', '==', 'unevaluated')
        .get();

    const sheets = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Sheet));
    logger.info('Found sheets to evaluate', { count: sheets.length, examId: exam.id });

    let processed = 0;
    let failed = 0;

    for (const sheet of sheets) {
        try {
            const sheetPath = await downloadSheet(sheet, sheetsDir);
            if (!sheetPath) {
                logger.error('Failed to download sheet', { sheetId: sheet.id });
                failed++;
                continue;
            }

            logger.info('Evaluating sheet', { sheetId: sheet.id, filename: sheet.filename });
            const evaluation = await evaluateWithGemini(questionPaper, answerKey, sheetPath);
            logger.info('Evaluation complete', {
                sheetId: sheet.id,
                score: evaluation.score,
                maxScore: evaluation.maxScore
            });

            const reportUrl = await uploadEvaluationReport(exam.id, sheet.id, evaluation);
            if (!reportUrl) {
                failed++;
                continue;
            }

            await updateSheetStatus(sheet.id, reportUrl, evaluation);
            processed++;
            evaluationStats.sheetsEvaluated++;

        } catch (err: any) {
            logger.error('Error processing sheet', { sheetId: sheet.id, error: err.message });
            failed++;
            evaluationStats.errors++;
        }
    }

    // Check if there are any remaining unevaluated sheets
    const remainingSnapshot = await db.collection('sheets')
        .where('exam_id', '==', exam.id)
        .where('status', '==', 'unevaluated')
        .get();

    const remainingCount = remainingSnapshot.size;

    // Update exam status to 'evaluated' if no unevaluated sheets remain
    if (remainingCount === 0) {
        await db.collection('exams').doc(exam.id).update({
            exam_status: 'evaluated',
            evaluatedAt: new Date().toISOString()
        });
        logger.info('✅ Exam marked as EVALUATED', {
            examId: exam.id,
            sheetsProcessed: processed,
            sheetsFailed: failed
        });
    } else {
        logger.warn('Exam has remaining unevaluated sheets', {
            examId: exam.id,
            remaining: remainingCount
        });
    }

    currentExamId = null;
    return { processed, failed };
}

async function runEvaluation(specificExamId?: string): Promise<{
    examsProcessed: number;
    totalSheets: number;
    totalFailed: number;
}> {
    if (isEvaluating) {
        throw new Error('Evaluation already in progress');
    }

    isEvaluating = true;
    evaluationStats.lastRun = new Date().toISOString();

    try {
        let query = db.collection('exams').where('exam_status', '==', 'evaluating');
        const snapshot = await query.get();
        let exams = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Exam));

        if (specificExamId) {
            exams = exams.filter(e => e.id === specificExamId);
        }

        logger.info('Starting evaluation run', { examCount: exams.length, specificExamId });

        let totalSheets = 0;
        let totalFailed = 0;

        for (const exam of exams) {
            const { processed, failed } = await processExam(exam);
            totalSheets += processed;
            totalFailed += failed;
            evaluationStats.examsProcessed++;
        }

        logger.info('Evaluation run complete', { examsProcessed: exams.length, totalSheets, totalFailed });

        return { examsProcessed: exams.length, totalSheets, totalFailed };

    } finally {
        isEvaluating = false;
        currentExamId = null;
    }
}

// ============================================================
// HTTP ENDPOINTS
// ============================================================

// Health check
app.get('/health', (req: Request, res: Response) => {
    res.json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        uptime: process.uptime()
    });
});

// Status
app.get('/status', (req: Request, res: Response) => {
    res.json({
        isEvaluating,
        currentExamId,
        stats: evaluationStats
    });
});

// Get pending exams
app.get('/exams/pending', async (req: Request, res: Response) => {
    try {
        const snapshot = await db.collection('exams')
            .where('exam_status', '==', 'evaluating')
            .get();

        const exams = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        res.json({ count: exams.length, exams });
    } catch (err: any) {
        res.status(500).json({ error: err.message });
    }
});

// Trigger evaluation for all pending
app.post('/evaluate', async (req: Request, res: Response) => {
    if (isEvaluating) {
        return res.status(409).json({
            error: 'Evaluation already in progress',
            currentExamId
        });
    }

    // Run in background
    res.json({ message: 'Evaluation started', status: 'running' });

    try {
        const result = await runEvaluation();
        logger.info('Evaluation completed via API', result);
    } catch (err: any) {
        logger.error('Evaluation failed', { error: err.message });
    }
});

// Trigger evaluation for specific exam
app.post('/evaluate/:examId', async (req: Request, res: Response) => {
    const { examId } = req.params;

    if (isEvaluating) {
        return res.status(409).json({
            error: 'Evaluation already in progress',
            currentExamId
        });
    }

    res.json({ message: 'Evaluation started', examId, status: 'running' });

    try {
        const result = await runEvaluation(examId);
        logger.info('Evaluation completed via API', { examId, ...result });
    } catch (err: any) {
        logger.error('Evaluation failed', { examId, error: err.message });
    }
});

// ============================================================
// START SERVER
// ============================================================

app.listen(PORT, () => {
    logger.info(`🚀 Pariksh Yantra Evaluation Server running on port ${PORT}`);
    logger.info('Endpoints:');
    logger.info('  GET  /health           - Health check');
    logger.info('  GET  /status           - Current status');
    logger.info('  GET  /exams/pending    - List pending exams');
    logger.info('  POST /evaluate         - Evaluate all pending');
    logger.info('  POST /evaluate/:examId - Evaluate specific exam');
});

// Graceful shutdown
process.on('SIGTERM', () => {
    logger.info('SIGTERM received, shutting down gracefully');
    process.exit(0);
});

process.on('SIGINT', () => {
    logger.info('SIGINT received, shutting down gracefully');
    process.exit(0);
});
