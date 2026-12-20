// src/server.js
import 'dotenv/config';
import mongoose from 'mongoose';
import app from './app.js';
import LoungeShift from './modules/lounge/models/LoungeShift.js';
import LoungeSession from './modules/lounge/models/LoungeSession.js';
import Tenant from './models/Tenant.js';
import { runBootstrapSeed } from './seeders/bootstrapSeed.js';

const PORT = process.env.PORT || 5000;
const CENTRAL_DB_URI = process.env.CENTRAL_DB_URI || 'mongodb://127.0.0.1:27017/sarh_central';

if (!process.env.JWT_SECRET) {
    console.error('❌ FATAL: JWT_SECRET environment variable is not set.');
    process.exit(1);
}

let server = null;

mongoose.connect(CENTRAL_DB_URI)
    .then(() => {
        console.log('✅ Connected successfully to SARH Central Database');
        server = app.listen(PORT, () => {
            console.log(`🚀 SARH Lounge Platform Engine is running on port ${PORT}`);
        });

        // تشغيل الفهارس والتهيئة الأساسية بالتوازي على نفس الاتصال دون تعطيل استجابة السيرفر
        Promise.all([
            Tenant.collection.dropIndex('ownerEmail_1').catch(() => {}),
            LoungeShift.init(),
            LoungeSession.init(),
            runBootstrapSeed()
        ])
            .then(() => {
                console.log('✅ SARH bootstrap seed & indexes verified');
            })
            .catch((initErr) => {
                console.error('⚠️ SARH bootstrap initialization warning:', initErr);
            });
    })
    .catch((err) => {
        console.error('❌ Database connection failed:', err);
        process.exit(1);
    });

const gracefulShutdown = async (signal) => {
    console.log(`⚠️ Received ${signal}. Closing SARH server gracefully...`);
    if (server) {
        server.close(async () => {
            await mongoose.disconnect();
            process.exit(0);
        });
    } else {
        await mongoose.disconnect();
        process.exit(0);
    }
};

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('unhandledRejection', (err) => {
    console.error('❌ Unhandled Promise Rejection:', err);
});
