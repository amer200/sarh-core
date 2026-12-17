// src/models/Tenant.js
import mongoose from 'mongoose';

const appSubscriptionSchema = new mongoose.Schema({
    status: {
        type: String,
        enum: ['inactive', 'trial', 'active', 'pending_approval', 'expired'],
        default: 'inactive'
    },
    plan: {
        type: String,
        enum: ['none', 'trial', 'monthly', 'yearly'],
        default: 'none'
    },
    trialEndsAt: { type: Date },
    expiresAt: { type: Date },
    graceEndsAt: { type: Date }
}, { _id: false });

const tenantSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true },
    subdomain: { type: String, required: true, unique: true, lowercase: true, trim: true },
    phone: { type: String, unique: true, sparse: true, trim: true },
    email: { type: String, unique: true, sparse: true, lowercase: true, trim: true },
    country: { type: String, default: 'EG' },
    currency: { type: String, default: 'ج.م' },
    taxRate: { type: Number, default: 14 },
    vatNumber: { type: String, default: '' },
    commercialRegister: { type: String, default: '' },
    address: { type: String, default: '' },
    instapayAddress: { type: String, default: '' },
    receiptFooter: { type: String, default: 'شكراً لزيارتكم' },
    logoUrl: { type: String, default: '' },

    // الحالة والاشتراك العام للمنشأة (يتوافق مع الـ Super Admin و Stripe/Invoices)
    subscription: {
        status: {
            type: String,
            enum: ['trial', 'active', 'expired', 'suspended'],
            default: 'trial'
        },
        plan: {
            type: String,
            enum: ['trial', 'monthly', 'yearly'],
            default: 'trial'
        },
        trialEndsAt: { type: Date },
        expiresAt: { type: Date }
    },

    // اشتراكات التطبيقات المنفصلة (تحدد فتح وغلق كل زر في لوحة التاجر)
    subscriptions: {
        pos: {
            type: appSubscriptionSchema,
            default: () => ({ status: 'inactive', plan: 'none' })
        },
        lounge: {
            type: appSubscriptionSchema,
            default: () => ({ status: 'inactive', plan: 'none' })
        },
        retail: {
            type: appSubscriptionSchema,
            default: () => ({ status: 'inactive', plan: 'none' })
        },
        fleet: {
            type: appSubscriptionSchema,
            default: () => ({ status: 'inactive', plan: 'none' })
        }
    },
    affiliateId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Affiliate',
        default: null,
        index: true
    },
    allowedModules: {
        type: [String],
        default: ['lounge']
    },
    loungePin: {
        type: String,
        default: '1234',
        trim: true,
        select: false
    },
    maxBranches: { type: Number, default: 1 },
    maxCashiers: { type: Number, default: 1 },
    isActive: { type: Boolean, default: true, index: true }
}, { timestamps: true });

tenantSchema.index({ 'subscription.status': 1, 'subscription.expiresAt': 1 });
tenantSchema.index({ 'subscriptions.lounge.status': 1, 'subscriptions.lounge.expiresAt': 1 });
tenantSchema.index({ 'subscriptions.lounge.trialEndsAt': 1 });

export default mongoose.model('Tenant', tenantSchema);