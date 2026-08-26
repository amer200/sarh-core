import mongoose from 'mongoose';

const transferItemSchema = new mongoose.Schema({
    productId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'RetailProduct',
        required: true
    },
    variantId: {
        type: mongoose.Schema.Types.ObjectId,
        required: true
    },
    productName: { type: String, required: true },
    sku: { type: String, required: true },
    barcode: { type: String, required: true },
    size: { type: String, default: '' },
    color: { type: String, default: '' },
    quantitySent: {
        type: Number,
        required: true,
        min: 1
    },
    quantityReceived: {
        type: Number,
        default: 0,
        min: 0
    }
}, { _id: false });

const retailTransferSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    transferNumber: {
        type: String,
        required: true
    },
    fromBranch: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'RetailBranch',
        required: true
    },
    toBranch: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'RetailBranch',
        required: true
    },
    items: [transferItemSchema],
    status: {
        type: String,
        enum: ['draft', 'in_transit', 'completed', 'cancelled'],
        default: 'draft'
    },
    notes: {
        type: String,
        default: ''
    },
    dispatchedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    },
    dispatchedAt: {
        type: Date
    },
    receivedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    },
    receivedAt: {
        type: Date
    }
}, { timestamps: true });

retailTransferSchema.index({ tenantId: 1, transferNumber: 1 }, { unique: true });

export default mongoose.model('RetailTransfer', retailTransferSchema);