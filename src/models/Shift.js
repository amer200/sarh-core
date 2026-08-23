// src/models/Shift.js
import mongoose from 'mongoose';

const shiftSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    cashierName: {
        type: String,
        required: true
    },
    shiftNumber: {
        type: String,
        required: true
    },
    status: {
        type: String,
        enum: ['open', 'closed'],
        default: 'open',
        index: true
    },
    openedAt: {
        type: Date,
        default: Date.now
    },
    closedAt: {
        type: Date
    },
    openingCash: {
        type: Number,
        required: true,
        default: 0 // رصيد بداية الدرج
    },
    cashSales: {
        type: Number,
        default: 0
    },
    cardSales: {
        type: Number,
        default: 0 // شبكة / مدى / فيزا
    },
    expenses: [{
        amount: Number,
        reason: String,
        time: { type: Date, default: Date.now }
    }],
    expectedCash: {
        type: Number,
        default: 0 // افتتاح الدرج + مبيعات الكاش - المصروفات
    },
    actualCash: {
        type: Number,
        default: 0 // المبلغ الفعلي الذي تم جَرْده عند القفل
    },
    difference: {
        type: Number,
        default: 0 // الفائض أو العجز
    },
    notes: String
}, { timestamps: true });

const Shift = mongoose.model('Shift', shiftSchema);
export default Shift;