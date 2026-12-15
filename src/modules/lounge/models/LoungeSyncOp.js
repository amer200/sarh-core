// src/modules/lounge/models/LoungeSyncOp.js
import mongoose from 'mongoose';

const loungeSyncOpSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    clientOpId: {
        type: String,
        required: true,
        trim: true
    },
    opType: {
        type: String,
        required: true,
        enum: [
            'SHIFT_OPEN',
            'SHIFT_CLOSE',
            'SESSION_START',
            'SESSION_SWITCH_MODE',
            'SESSION_STOP',
            'CHARGE_ADD',
            'CHARGE_REMOVE',
            'DIRECT_ORDER',
            'REFUND_REQUEST'
        ]
    },
    status: {
        type: String,
        enum: ['processing', 'applied', 'failed'],
        default: 'applied'
    },
    clientTimestamp: {
        type: Date,
        default: null
    },
    result: {
        type: mongoose.Schema.Types.Mixed,
        default: null
    },
    processedAt: {
        type: Date,
        default: Date.now
    }
}, { timestamps: true });

loungeSyncOpSchema.index({ tenantId: 1, clientOpId: 1 }, { unique: true });

export default mongoose.model('LoungeSyncOp', loungeSyncOpSchema);
