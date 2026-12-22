// src/modules/lounge/models/LoungeRoom.js
import crypto from 'crypto';
import mongoose from 'mongoose';

const loungeRoomSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    name: { type: String, required: true, trim: true },
    category: { type: String, default: 'بلايستيشن', trim: true },
    icon: { type: String, default: '🎮', trim: true },
    billingMode: {
        type: String,
        enum: ['ps', 'hourly', 'orders_only'],
        default: 'ps'
    },
    minBillableMinutes: {
        type: Number,
        default: 0,
        min: 0,
        max: 180
    },
    deviceType: {
        type: String,
        enum: ['PS', 'SIM'],
        default: 'PS'
    },
    supportsPS4: { type: Boolean, default: true },
    supportsPS5: { type: Boolean, default: true },
    rates: {
        ps4Single: { type: Number, default: 20 },
        ps4Multi: { type: Number, default: 30 },
        ps5Single: { type: Number, default: 40 },
        ps5Multi: { type: Number, default: 50 },
        simPrice: { type: Number, default: 60 }
    },
    qrToken: {
        type: String,
        index: true
    },
    isActive: { type: Boolean, default: true }
}, { timestamps: true });

loungeRoomSchema.pre('save', function (next) {
    if (!this.qrToken) {
        this.qrToken = crypto.randomBytes(8).toString('hex');
    }
    next();
});

loungeRoomSchema.index({ tenantId: 1, name: 1 });

export default mongoose.model('LoungeRoom', loungeRoomSchema);