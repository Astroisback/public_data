// Test Supabase upload
import { supabase, SUPABASE_BUCKET } from './config.js';

async function testUpload() {
    console.log('🧪 Testing Supabase upload...\n');

    const testContent = 'Test file content - ' + new Date().toISOString();
    const testPath = 'test/upload_test.txt';

    const { data, error } = await supabase.storage
        .from(SUPABASE_BUCKET)
        .upload(testPath, new Blob([testContent], { type: 'text/plain' }), {
            cacheControl: '3600',
            upsert: true
        });

    if (error) {
        console.log('❌ Upload FAILED!');
        console.log('Error:', error.message);
        console.log('\n👉 This means Supabase Storage policies are not set correctly.');
        console.log('   Go to Supabase Dashboard → Storage → uploads bucket → Policies');
        console.log('   And add policies for INSERT, SELECT, UPDATE');
    } else {
        console.log('✅ Upload SUCCESS!');
        console.log('Path:', data.path);

        // Get public URL
        const { data: urlData } = supabase.storage
            .from(SUPABASE_BUCKET)
            .getPublicUrl(testPath);

        console.log('URL:', urlData.publicUrl);
    }
}

testUpload().then(() => process.exit(0)).catch(err => {
    console.error('Fatal error:', err);
    process.exit(1);
});
