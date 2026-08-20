// src/server.js
import mongoose from 'mongoose';
import app from './app.js';

const PORT = process.env.PORT || 5000;
const CENTRAL_DB_URI = process.env.CENTRAL_DB_URI || 'mongodb://127.0.0.1:27017/sarh_central';

mongoose.connect(CENTRAL_DB_URI)
    .then(() => {
        console.log('✅ Connected successfully to SARH Central Database');
        app.listen(PORT, () => {
            console.log(`🚀 SARH Platform Engine is running on port ${PORT}`);
        });
    })
    .catch((err) => {
        console.error('❌ Database connection failed:', err);
        process.exit(1);
    });