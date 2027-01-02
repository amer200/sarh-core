// src/modules/riders/models/Rider.js
import mongoose from 'mongoose';

const riderSchema = new mongoose.Schema({
    name: {
        type: String,
        required: [true, 'اسم الطيّار مطلوب'],
        trim: true
    },
    phone: {
        type: String,
        required: [true, 'رقم الموبايل مطلوب'],
        unique: true,
        trim: true,
        index: true
    },
    pinHash: {
        type: String,
        required: true
    },
    city: {
        type: String,
        default: 'aswan',
        trim: true,
        lowercase: true,
        index: true
    },
    zone: {
        type: String,
        default: 'مركز أسوان (من صحاري لحد دراو)',
        trim: true
    },
    vehicleType: {
        type: String,
        enum: ['motorcycle', 'scooter', 'bicycle', 'car'],
        default: 'motorcycle'
    },
    status: {
        type: String,
        enum: ['pending_approval', 'active', 'suspended'],
        default: 'pending_approval',
        index: true
    },
    isOnline: {
        type: Boolean,
        default: false,
        index: true
    },
    fcmToken: {
        type: String,
        default: null
    },
    lastSeenAt: {
        type: Date,
        default: null
    },
    onlineSince: {
        type: Date,
        default: null
    },
    availabilityCheckSentAt: {
        type: Date,
        default: null
    },
    offlineRemindAt: {
        type: Date,
        default: null
    },
    completedOrdersCount: {
        type: Number,
        default: 0
    },
    ratingSum: { type: Number, default: 0 },
    ratingCount: { type: Number, default: 0 },
    ratingAvg: { type: Number, default: 5.0 },
    activatedAt: { type: Date, default: null },
    docsDeadlineAt: { type: Date, default: null },
    docsStatus: {
        type: String,
        enum: ['missing', 'submitted', 'approved', 'rejected'],
        default: 'missing'
    },
    docsSubmittedAt: { type: Date, default: null },
    idOrLicenseImage: { type: String, default: '' },
    vehicleLicenseImage: { type: String, default: '' }
}, { timestamps: true });

riderSchema.index({ city: 1, status: 1, isOnline: 1 });

export default mongoose.model('Rider', riderSchema);
