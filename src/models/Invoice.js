// src/models/Invoice.js
import mongoose from 'mongoose';

const invoiceSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    invoiceNumber: {
        type: String,
        required: true
    },
    moduleKey: {
        type: String,
        enum: ['pos', 'retail', 'fleet', 'lounge'],
        required: true,
        default: 'pos'
    },
    amount: {
        type: Number,
        required: true
    },
    currency: {
        type: String,
        enum: ['SAR', 'EGP', 'USD'],
        default: 'EGP'
    },
    plan: {
        type: String,
        enum: ['monthly', 'yearly'],
        required: true
    },
    status: {
        type: String,
        enum: ['pending', 'paid', 'failed'],
        default: 'pending',
        index: true
    },
    affiliateCommission: {
        affiliateId: { type: mongoose.Schema.Types.ObjectId, ref: 'Affiliate' },
        commissionAmount: { type: Number, default: 0 },
        rate: { type: Number, default: 0.25 },
        paidStatus: { type: String, enum: ['credited', 'none'], default: 'none' }
    },
    paymentMethod: {
        type: String,
        default: 'card'
    },
    paidAt: {
        type: Date
    }
}, { timestamps: true });

// فهرس مركب يمنع تكرار رقم الفاتورة لنفس المنشأة فقط
invoiceSchema.index({ tenantId: 1, invoiceNumber: 1 }, { unique: true });

const Invoice = mongoose.model('Invoice', invoiceSchema);
export default Invoice;