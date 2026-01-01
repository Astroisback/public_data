// Quick debug script to check sheets in Firestore
import { db } from './config.js';

async function checkSheets() {
    const examId = 'CSE_MATH_SEMESTER_SECTIONA_HINDI_20251229';

    console.log(`\n🔍 Checking sheets for exam: ${examId}\n`);

    // Get all sheets for this exam (regardless of status)
    const allSheets = await db.collection('sheets')
        .where('exam_id', '==', examId)
        .get();

    console.log(`Total sheets found: ${allSheets.size}`);

    if (allSheets.size > 0) {
        console.log('\nSheet details:');
        allSheets.docs.forEach((doc, i) => {
            const data = doc.data();
            console.log(`\n${i + 1}. ID: ${doc.id}`);
            console.log(`   Status: ${data.status}`);
            console.log(`   Filename: ${data.filename}`);
            console.log(`   Student ID: ${data.student_id || '(not mapped)'}`);
        });
    }

    // Also check exam details
    const examDoc = await db.collection('exams').doc(examId).get();
    if (examDoc.exists) {
        const exam = examDoc.data();
        console.log(`\n📋 Exam Status: ${exam?.exam_status}`);
        console.log(`   Question Paper: ${exam?.question_paper ? 'Yes' : 'No'}`);
        console.log(`   Answer Key: ${exam?.answer_key ? 'Yes' : 'No'}`);
    }
}

checkSheets().then(() => process.exit(0)).catch(err => {
    console.error(err);
    process.exit(1);
});
