// src/modules/lounge/models/LoungeSession.js
import mongoose from 'mongoose';

const intervalSchema = new mongoose.Schema({
    playMode: { type: String, enum: ['single', 'multi'], default: 'single' },
    startTime: { type: Date, default: Date.now },
    endTime: { type: Date, default: null },
    actualMins: { type: Number, default: 0 },
    billedMins: { type: Number, default: 0 },
    cost: { type: Number, default: 0 }
}, { _id: false });

const chargeSchema = new mongoose.Schema({
    // تم تغيير النوع إلى Mixed لمنع خطأ Cast to ObjectId عند تمرير "p1" أو "p4"
    productId: { type: mongoose.Schema.Types.Mixed, default: null },
    clientChargeId: { type: String, default: null },
    description: { type: String, required: true },
    price: { type: Number, required: true },
    qty: { type: Number, default: 1 },
    type: { type: String, enum: ['order', 'penalty'], default: 'order' },
    status: {
        type: String,
        enum: ['active', 'pending_refund', 'refunded'],
        default: 'active'
    },
    createdAt: { type: Date, default: Date.now }
}, { _id: true });

const loungeSessionSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    shiftId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'LoungeShift',
        default: null
    },
    roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'LoungeRoom', required: true },
    status: {
        type: String,
        enum: ['active', 'pending_void', 'closed', 'voided'],
        default: 'active',
        index: true
    },
    consoleType: { type: String, enum: ['PS4', 'PS5', 'SIM'], default: 'PS4' },
    targetMinutes: { type: Number, default: 0 },
    startTime: { type: Date, default: Date.now },
    endTime: { type: Date, default: null },
    intervals: [intervalSchema],
    charges: [chargeSchema],
    timeCost: { type: Number, default: 0 },
    ordersCost: { type: Number, default: 0 },
    totalPrice: { type: Number, default: 0 },
    sessionPin: { type: String, default: null }
}, { timestamps: true });

loungeSessionSchema.pre('save', function () {
    if (!this.sessionPin) {
        this.sessionPin = String(Math.floor(100 + Math.random() * 900));
    }
});

loungeSessionSchema.index(
    { tenantId: 1, roomId: 1 },
    { 
        unique: true, 
        partialFilterExpression: { status: { $in: ['active', 'pending_void'] } } 
    }
);

export default mongoose.model('LoungeSession', loungeSessionSchema);