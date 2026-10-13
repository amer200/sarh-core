// src/models/Order.js
import mongoose from 'mongoose';

const OrderItemSchema = new mongoose.Schema({
    productId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Product',
        required: true
    },
    name: { type: String, required: true },
    unitPrice: { type: Number, required: true },
    costPrice: { type: Number, default: 0 },
    quantity: { type: Number, required: true },
    returnedQuantity: { type: Number, default: 0 },
    totalPrice: { type: Number, required: true }
});

const OrderSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    shiftId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Shift',
        required: true
    },
    invoiceNumber: {
        type: String,
        required: true
    },
    items: [OrderItemSchema],
    financials: {
        subtotal: { type: Number, required: true },
        taxAmount: { type: Number, required: true },
        discount: { type: Number, default: 0 },
        totalAmount: { type: Number, required: true },
        paymentMethod: { type: String, enum: ['cash', 'card'], default: 'cash' },
        paidCash: { type: Number, default: 0 },
        paidCard: { type: Number, default: 0 },
        changeGiven: { type: Number, default: 0 }
    },
    customer: {
        name: { type: String, default: 'عميل نقدي' },
        phone: String,
        vatNumber: String
    },
    cashierName: { type: String, default: 'كاشير عام' },
    status: {
        type: String,
        enum: ['completed', 'partially_returned', 'fully_returned'],
        default: 'completed'
    },
    createdAt: {
        type: Date,
        default: Date.now
    }
}, { timestamps: true });

// فهرس مركب يضمن فرادة رقم الفاتورة لكل منشأة على حدة
OrderSchema.index({ tenantId: 1, invoiceNumber: 1 }, { unique: true });

export default mongoose.models.Order || mongoose.model('Order', OrderSchema);