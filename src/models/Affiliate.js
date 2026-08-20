// models/Affiliate.js
import mongoose from 'mongoose';

const affiliateSchema = new mongoose.Schema({
    fullName: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    phone: { type: String, required: true },
    referralCode: { type: String, required: true, unique: true, uppercase: true },
    commissionRate: { type: Number, default: 0.25 }, // 25% نسبة دائمة
    wallet: {
        totalEarned: { type: Number, default: 0 },
        currentBalance: { type: Number, default: 0 },
        payoutHistory: [{
            amount: Number,
            payoutDate: Date,
            method: String,
            reference: String
        }]
    },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' }
}, { timestamps: true });

export default mongoose.model('Affiliate', affiliateSchema);