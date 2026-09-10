import mongoose from 'mongoose';

const saleItemSchema = new mongoose.Schema({
    productId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'RetailProduct',
        required: true
    },
    variantId: {
        type: mongoose.Schema.Types.ObjectId,
        required: true
    },
    shiftId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'RetailShift',
        required: true,
        index: true
    },
    name: { type: String, required: true },
    brand: { type: String, default: '' },
    sku: { type: String, required: true },
    barcode: { type: String, required: true },
    size: { type: String, default: '' },
    color: { type: String, default: '' },
    unitPrice: { type: Number, required: true },
    quantity: { type: Number, required: true, min: 1 },
    totalPrice: { type: Number, required: true }
}, { _id: false });

const retailSaleSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    branchId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'RetailBranch',
        required: true
    },
    invoiceNumber: {
        type: String,
        required: true
    },
    items: [saleItemSchema],
    subtotal: {
        type: Number,
        required: true
    },
    taxAmount: {
        type: Number,
        default: 0
    },
    discountAmount: {
        type: Number,
        default: 0
    },
    grandTotal: {
        type: Number,
        required: true
    },
    paymentMethod: {
        type: String,
        enum: ['cash', 'card', 'instapay', 'split'],
        default: 'cash'
    },
    customerPhone: {
        type: String,
        default: ''
    },
    status: {
        type: String,
        enum: ['completed', 'refunded', 'exchanged'],
        default: 'completed'
    },
    cashierId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    }
}, { timestamps: true });

retailSaleSchema.index({ tenantId: 1, invoiceNumber: 1 }, { unique: true });
retailSaleSchema.index({ tenantId: 1, branchId: 1, createdAt: -1 });

export default mongoose.model('RetailSale', retailSaleSchema);