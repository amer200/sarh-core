// src/models/Invoice.js
import mongoose from 'mongoose';

const invoiceSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true
    },
    invoiceNumber: {
        type: String,
        unique: true,
        required: true
    },
    amount: {
        type: Number,
        required: true
    },
    currency: {
        type: String,
        enum: ['SAR', 'EGP', 'USD'],
        default: 'SAR'
    },
    plan: {
        type: String,
        enum: ['monthly', 'yearly'],
        required: true
    },
    status: {
        type: String,
        enum: ['pending', 'paid', 'failed'],
        default: 'pending'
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

const Invoice = mongoose.model('Invoice', invoiceSchema);
export default Invoice;