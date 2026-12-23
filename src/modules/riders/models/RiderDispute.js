// src/modules/riders/models/RiderDispute.js
import mongoose from 'mongoose';

const riderDisputeSchema = new mongoose.Schema({
    orderId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'DeliveryOrder',
        required: true,
        index: true
    },
    orderCode: {
        type: String,
        required: true,
        trim: true
    },
    city: {
        type: String,
        default: 'aswan',
        lowercase: true,
        trim: true,
        index: true
    },
    reportedByRole: {
        type: String,
        enum: ['customer', 'rider'],
        required: true
    },
    reporterName: {
        type: String,
        default: '',
        trim: true
    },
    reporterPhone: {
        type: String,
        default: '',
        trim: true
    },
    type: {
        type: String,
        enum: ['cancel_request', 'complaint'],
        default: 'cancel_request'
    },
    reason: {
        type: String,
        required: [true, 'سبب الشكوى أو طلب الإلغاء مطلوب'],
        trim: true
    },
    status: {
        type: String,
        enum: ['open', 'resolved'],
        default: 'open',
        index: true
    },
    adminNote: {
        type: String,
        default: '',
        trim: true
    },
    resolvedAt: {
        type: Date,
        default: null
    }
}, { timestamps: true });

riderDisputeSchema.index({ orderId: 1, reportedByRole: 1, status: 1 });

export default mongoose.model('RiderDispute', riderDisputeSchema);
