import { config } from 'dotenv';
import { initializeApp, cert, ServiceAccount } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createClient } from '@supabase/supabase-js';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

// Load environment variables
const __dirname = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(__dirname, '../.env') });

// Firebase Admin initialization
const serviceAccountPath = resolve(__dirname, '..', process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '');
const serviceAccount = JSON.parse(readFileSync(serviceAccountPath, 'utf-8')) as ServiceAccount;

initializeApp({
    credential: cert(serviceAccount)
});

export const db = getFirestore();

// Supabase client
export const supabase = createClient(
    process.env.SUPABASE_URL || '',
    process.env.SUPABASE_ANON_KEY || ''
);

export const SUPABASE_BUCKET = process.env.SUPABASE_BUCKET || 'uploads';

// Gemini AI client
export const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || '');
export const geminiModel = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });

// Downloads directory
export const DOWNLOADS_DIR = resolve(__dirname, '../downloads');
