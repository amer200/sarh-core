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
    notes: { type: String, default: '' },
    modifiers: [{
        name: { type: String },
        price: { type: Number, default: 0 }
    }],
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
    // نوع الطلب الأساسي
    orderType: {
        type: String,
        enum: ['takeaway', 'dine_in', 'delivery'],
        default: 'takeaway',
        index: true
    },
    // حالة الطلب ومسار السداد
    orderStatus: {
        type: String,
        enum: ['open', 'kitchen', 'kitchen_preparing', 'ready', 'completed', 'partially_returned', 'fully_returned', 'cancelled'],
        default: 'completed',
        index: true
    },
    // بيانات الصالة والطاولة
    tableId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'RestaurantTable',
        default: null
    },
    tableNumber: {
        type: String,
        default: ''
    },
    // بيانات الدليفري والتوصيل
    deliveryInfo: {
        customerName: { type: String, default: '' },
        customerPhone: { type: String, default: '' },
        deliveryAddress: { type: String, default: '' },
        deliveryFee: { type: Number, default: 0 },
        driverName: { type: String, default: '' }
    },
    items: [OrderItemSchema],
    financials: {
        subtotal: { type: Number, required: true },
        taxAmount: { type: Number, required: true },
        discount: { type: Number, default: 0 },
        deliveryFee: { type: Number, default: 0 },
        totalAmount: { type: Number, required: true },
        paymentMethod: { type: String, enum: ['cash', 'card', 'unpaid'], default: 'cash' },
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
    settledAt: { type: Date, default: null } // وقت السداد الفعلي للطلبات المعلقة
}, { timestamps: true });

OrderSchema.index({ tenantId: 1, invoiceNumber: 1 }, { unique: true });
OrderSchema.index({ tenantId: 1, orderType: 1, orderStatus: 1 });

export default mongoose.models.Order || mongoose.model('Order', OrderSchema);