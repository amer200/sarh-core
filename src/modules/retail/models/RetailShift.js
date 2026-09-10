// src/modules/retail/models/RetailShift.js
import mongoose from 'mongoose';

const retailShiftSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    branchId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'RetailBranch',
        required: true
    },
    cashierId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    cashierName: { type: String, required: true },
    shiftNumber: { type: String, required: true },
    status: { type: String, enum: ['open', 'closed'], default: 'open', index: true },
    openedAt: { type: Date, default: Date.now },
    closedAt: { type: Date },
    openingCash: { type: Number, default: 0 },
    cashSales: { type: Number, default: 0 },
    cardSales: { type: Number, default: 0 },
    instapaySales: { type: Number, default: 0 },
    totalSales: { type: Number, default: 0 },
    expenses: [{
        amount: Number,
        reason: String,
        time: { type: Date, default: Date.now }
    }],
    expectedCash: { type: Number, default: 0 },
    actualCash: { type: Number, default: 0 },
    difference: { type: Number, default: 0 },
    notes: { type: String, default: '' }
}, { timestamps: true });

retailShiftSchema.index({ tenantId: 1, shiftNumber: 1 });

export default mongoose.model('RetailShift', retailShiftSchema);