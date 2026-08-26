import mongoose from 'mongoose';

const retailBranchSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    name: {
        type: String,
        required: true,
        trim: true
    },
    code: {
        type: String,
        required: true,
        uppercase: true,
        trim: true
    },
    isMain: {
        type: Boolean,
        default: false
    },
    address: {
        type: String,
        default: ''
    },
    phone: {
        type: String,
        default: ''
    },
    isActive: {
        type: Boolean,
        default: true
    }
}, { timestamps: true });

retailBranchSchema.index({ tenantId: 1, code: 1 }, { unique: true });

export default mongoose.model('RetailBranch', retailBranchSchema);