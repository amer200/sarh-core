// src/modules/riders/models/DeliveryOrder.js
import mongoose from 'mongoose';

const deliveryOrderSchema = new mongoose.Schema({
    orderCode: {
        type: String,
        unique: true,
        index: true
    },
    city: {
        type: String,
        default: 'aswan',
        trim: true,
        lowercase: true,
        index: true
    },
    zone: {
        type: String,
        default: 'مركز أسوان (من صحاري لحد دراو)',
        trim: true
    },
    merchantName: {
        type: String,
        default: '',
        trim: true
    },
    pickupAddress: {
        type: String,
        required: [true, 'عنوان الاستلام مطلوب'],
        trim: true
    },
    pickupMapsUrl: {
        type: String,
        default: '',
        trim: true
    },
    dropoffAddress: {
        type: String,
        required: [true, 'عنوان التوصيل مطلوب'],
        trim: true
    },
    dropoffMapsUrl: {
        type: String,
        default: '',
        trim: true
    },
    customerName: {
        type: String,
        default: '',
        trim: true
    },
    customerPhone: {
        type: String,
        required: [true, 'رقم موبايل العميل مطلوب'],
        trim: true
    },
    notes: {
        type: String,
        default: '',
        trim: true
    },
    // فصل الفلوس بدقة (جاهز للربط بالمطاعم والصيدليات لاحقاً)
    orderAmount: {
        type: Number,
        default: 0,
        min: 0
    },
    deliveryFee: {
        type: Number,
        required: [true, 'أجر التوصيل مطلوب'],
        min: 0
    },
    platformFee: {
        type: Number,
        default: 0,
        min: 0
    },
    paymentMethod: {
        type: String,
        enum: ['cash_on_delivery', 'prepaid'],
        default: 'cash_on_delivery'
    },
    status: {
        type: String,
        enum: ['pending', 'accepted', 'picked_up', 'delivered', 'cancelled'],
        default: 'pending',
        index: true
    },
    riderId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Rider',
        default: null,
        index: true
    },
    acceptedAt: { type: Date, default: null },
    pickedUpAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, default: '' }
}, { timestamps: true });

deliveryOrderSchema.pre('save', function () {
    if (!this.orderCode) {
        const rand = Math.floor(1000 + Math.random() * 9000);
        const tsPart = String(Date.now()).slice(-3);
        this.orderCode = `RD-${tsPart}${rand}`;
    }
});

deliveryOrderSchema.index({ city: 1, status: 1, createdAt: -1 });

export default mongoose.model('DeliveryOrder', deliveryOrderSchema);
