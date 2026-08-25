import mongoose from 'mongoose';

const PaymentProofSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true
    },
    senderPhoneOrName: {
        type: String,
        required: true
    },
    amount: {
        type: Number,
        required: true
    },
    paymentMethod: {
        type: String,
        enum: ['instapay', 'vodafone_cash', 'bank_transfer'],
        required: true
    },
    screenshotUrl: {
        type: String, // رابط الصورة أو Base64
        required: true
    },
    notes: {
        type: String
    },
    status: {
        type: String,
        enum: ['pending', 'approved', 'rejected'],
        default: 'pending'
    },
    reviewedAt: {
        type: Date
    }
}, { timestamps: true });

export default mongoose.models.PaymentProof || mongoose.model('PaymentProof', PaymentProofSchema);