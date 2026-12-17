// src/models/PendingRegistration.js
import mongoose from 'mongoose';

const pendingRegistrationSchema = new mongoose.Schema({
    tenantName: { type: String, required: true, trim: true },
    subdomain: { type: String, required: true, lowercase: true, trim: true, index: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    phone: { type: String, required: true, trim: true, index: true },
    passwordHash: { type: String, required: true },
    country: { type: String, default: 'EG' },
    verificationCode: { type: String, required: true, unique: true, index: true },
    status: {
        type: String,
        enum: ['pending', 'verified', 'expired'],
        default: 'pending'
    },
    verifiedTenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', default: null },
    verifiedUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    expiresAt: {
        type: Date,
        required: true,
        index: { expires: 0 }
    }
}, { timestamps: true });

export default mongoose.model('PendingRegistration', pendingRegistrationSchema);
