// src/modules/lounge/models/LoungeRefund.js
import mongoose from 'mongoose';

const loungeRefundSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    shiftId: { type: mongoose.Schema.Types.ObjectId, ref: 'LoungeShift' },
    sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'LoungeSession', default: null },
    type: { type: String, enum: ['time', 'all', 'charge'], default: 'time' },
    roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'LoungeRoom' },
    description: { type: String, required: true },
    amount: { type: Number, default: 0 },
    timeAmount: { type: Number, default: 0 },
    ordersAmount: { type: Number, default: 0 },
    billedHours: { type: Number, default: 0 },
    custodyHeld: { type: Boolean, default: false },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    createdAt: { type: Date, default: Date.now }
}, { timestamps: true });

loungeRefundSchema.index({ tenantId: 1, status: 1 });

export default mongoose.model('LoungeRefund', loungeRefundSchema);