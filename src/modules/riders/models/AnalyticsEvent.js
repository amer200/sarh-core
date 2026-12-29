// src/modules/riders/models/AnalyticsEvent.js
import mongoose from 'mongoose';

const analyticsEventSchema = new mongoose.Schema({
    sessionId: {
        type: String,
        required: true,
        trim: true,
        index: true
    },
    event: {
        type: String,
        required: true,
        trim: true,
        index: true
    },
    page: {
        type: String,
        default: '/',
        trim: true,
        index: true
    },
    label: {
        type: String,
        default: '',
        trim: true
    },
    source: {
        type: String,
        default: 'direct',
        trim: true,
        index: true
    },
    createdAt: {
        type: Date,
        default: Date.now,
        expires: 60 * 60 * 24 * 30 // حذف تلقائي بعد 30 يوم
    }
});

export default mongoose.model('AnalyticsEvent', analyticsEventSchema);
