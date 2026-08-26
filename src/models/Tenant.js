import mongoose from 'mongoose';

// هيكل اشتراك كل تطبيق بشكل منفصل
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
    phone: { type: String, default: '' },
    email: { type: String, default: '' },
    country: { type: String, default: 'EG' },
    currency: { type: String, default: 'ج.م' },
    taxRate: { type: Number, default: 14 },
    vatNumber: { type: String, default: '' },
    commercialRegister: { type: String, default: '' },
    address: { type: String, default: '' },
    instapayAddress: { type: String, default: '' },
    receiptFooter: { type: String, default: 'شكراً لزيارتكم' },

    // اشتراكات التطبيقات المنفصلة
    subscriptions: {
        pos: {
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

    isActive: { type: Boolean, default: true }
}, { timestamps: true });

export default mongoose.model('Tenant', tenantSchema);