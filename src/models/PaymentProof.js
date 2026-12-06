import mongoose from 'mongoose';

const paymentProofSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    // التطبيق المستهدف بالدفع
    appModule: {
        type: String,
        enum: ['pos', 'retail', 'fleet', 'lounge'],
        required: true,
        default: 'lounge'
    },
    senderPhoneOrName: { type: String, required: true },
    amount: { type: Number, required: true },
    paymentMethod: {
        type: String,
        enum: ['instapay', 'e_wallet', 'vodafone_cash', 'bank_transfer'],
        default: 'instapay'
    },
    screenshotUrl: { type: String, required: true },
    notes: { type: String, default: '' },
    status: {
        type: String,
        enum: ['pending', 'approved', 'rejected'],
        default: 'pending'
    },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date }
}, { timestamps: true });

paymentProofSchema.index({ tenantId: 1, appModule: 1, status: 1 });
paymentProofSchema.index({ status: 1, createdAt: -1 });

export default mongoose.model('PaymentProof', paymentProofSchema);