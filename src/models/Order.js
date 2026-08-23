// src/models/Order.js
import mongoose from 'mongoose';

const orderItemSchema = new mongoose.Schema({
    productId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Product',
        required: true
    },
    name: { type: String, required: true },
    unitPrice: { type: Number, required: true },
    costPrice: { type: Number, default: 0 },
    quantity: { type: Number, required: true, min: 1 },
    totalPrice: { type: Number, required: true }
});

const orderSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    shiftId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Shift',
        index: true
    },
    invoiceNumber: {
        type: String,
        required: true,
        unique: true,
        index: true
    },
    items: [orderItemSchema],
    financials: {
        subtotal: { type: Number, required: true },
        taxAmount: { type: Number, required: true },
        discount: { type: Number, default: 0 },
        totalAmount: { type: Number, required: true },
        paymentMethod: {
            type: String,
            enum: ['cash', 'card', 'split', 'credit'],
            default: 'cash'
        },
        paidCash: { type: Number, default: 0 },
        paidCard: { type: Number, default: 0 },
        changeGiven: { type: Number, default: 0 } // الباقي للعميل
    },
    customer: {
        name: { type: String, default: 'عميل نقدي' },
        phone: String,
        vatNumber: String // للشركات والمؤسسات
    },
    cashierName: {
        type: String,
        default: 'كاشير'
    }
}, { timestamps: true });

const Order = mongoose.model('Order', orderSchema);
export default Order;