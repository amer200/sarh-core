// models/Tenant.js
import mongoose from 'mongoose';

const tenantSchema = new mongoose.Schema({
    name: { type: String, required: true },
    subdomain: { type: String, required: true, unique: true, lowercase: true, trim: true },
    ownerEmail: { type: String, required: true, unique: true },
    phone: { type: String, required: true },
    country: { type: String, enum: ['SA', 'EG', 'AE', 'OTHER'], default: 'SA' },
    activeModules: [{ type: String }], // e.g., ['shipping', 'pos', 'playstation']
    subscription: {
        status: { type: String, enum: ['trial', 'active', 'suspended', 'cancelled'], default: 'trial' },
        planId: { type: mongoose.Schema.Types.ObjectId, ref: 'Plan' },
        expiresAt: { type: Date },
        lastPaymentDate: { type: Date }
    },
    affiliateId: { type: mongoose.Schema.Types.ObjectId, ref: 'Affiliate', default: null },
    dbUri: { type: String } // مسار الاتصال المعزول
}, { timestamps: true });

export default mongoose.model('Tenant', tenantSchema);