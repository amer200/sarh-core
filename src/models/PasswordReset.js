// src/models/PasswordReset.js
import mongoose from 'mongoose';

const passwordResetSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    phone: { type: String, required: true, trim: true, index: true },
    resetCode: { type: String, required: true, unique: true, index: true },
    status: {
        type: String,
        enum: ['pending', 'verified', 'completed'],
        default: 'pending'
    },
    resetToken: { type: String, default: null },
    expiresAt: {
        type: Date,
        required: true,
        index: { expires: 0 }
    }
}, { timestamps: true });

export default mongoose.model('PasswordReset', passwordResetSchema);
