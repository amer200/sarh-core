// src/modules/lounge/models/LoungeShift.js
import mongoose from 'mongoose';

const loungeShiftSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    cashierName: { type: String, required: true },
    shiftNumber: { type: String, required: true },
    status: { type: String, enum: ['open', 'closed'], default: 'open', index: true },
    openedAt: { type: Date, default: Date.now },
    closedAt: { type: Date },
    openingCash: { type: Number, default: 0 },
    timeSales: { type: Number, default: 0 },
    ordersSales: { type: Number, default: 0 },
    directCafeSales: { type: Number, default: 0 },
    totalSales: { type: Number, default: 0 },
    totalHoursBilled: { type: Number, default: 0 },
    expectedCash: { type: Number, default: 0 },
    actualCash: { type: Number, default: 0 },
    difference: { type: Number, default: 0 },
    notes: { type: String, default: '' }
}, { timestamps: true });

loungeShiftSchema.index({ tenantId: 1, shiftNumber: 1 });
loungeShiftSchema.index(
    { tenantId: 1, status: 1 },
    {
        name: 'uniq_open_shift_per_tenant',
        unique: true,
        partialFilterExpression: { status: 'open' }
    }
);

export default mongoose.model('LoungeShift', loungeShiftSchema);