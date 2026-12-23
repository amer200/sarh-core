// src/modules/riders/models/RiderOtpSession.js
import mongoose from 'mongoose';

const riderOtpSessionSchema = new mongoose.Schema({
    purpose: {
        type: String,
        enum: ['register', 'reset_pin'],
        required: true
    },
    phone: {
        type: String,
        required: true,
        trim: true,
        index: true
    },
    verificationCode: {
        type: String,
        required: true,
        unique: true,
        index: true
    },
    payload: {
        name: { type: String, default: '' },
        pinHash: { type: String, default: '' },
        accountType: { type: String, enum: ['customer', 'merchant'], default: 'customer' },
        city: { type: String, default: 'aswan' }
    },
    status: {
        type: String,
        enum: ['pending', 'verified', 'completed'],
        default: 'pending',
        index: true
    },
    resetToken: {
        type: String,
        default: null
    },
    customerId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'RiderCustomer',
        default: null
    },
    expiresAt: {
        type: Date,
        required: true,
        index: { expires: 0 }
    }
}, { timestamps: true });

export default mongoose.model('RiderOtpSession', riderOtpSessionSchema);
