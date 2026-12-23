// src/modules/riders/models/RiderExpense.js
import mongoose from 'mongoose';

const riderExpenseSchema = new mongoose.Schema({
    riderId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Rider',
        required: true,
        index: true
    },
    category: {
        type: String,
        enum: ['fuel', 'maintenance', 'oil', 'other'],
        default: 'fuel'
    },
    amount: {
        type: Number,
        required: [true, 'قيمة المصروف مطلوبة'],
        min: 1
    },
    note: {
        type: String,
        default: '',
        trim: true
    },
    dayKey: {
        type: String,
        required: true,
        index: true
    }
}, { timestamps: true });

riderExpenseSchema.index({ riderId: 1, dayKey: -1, createdAt: -1 });

export default mongoose.model('RiderExpense', riderExpenseSchema);
