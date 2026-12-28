// src/modules/riders/models/DeliveryOrder.js
import crypto from 'crypto';
import mongoose from 'mongoose';

const coordsSchema = new mongoose.Schema({
    lat: { type: Number, default: null },
    lng: { type: Number, default: null }
}, { _id: false });

const deliveryOrderSchema = new mongoose.Schema({
    orderCode: {
        type: String,
        unique: true,
        index: true
    },
    trackingToken: {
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
    requesterType: {
        type: String,
        enum: ['customer', 'merchant'],
        default: 'customer'
    },
    serviceType: {
        type: String,
        enum: ['delivery', 'ride'],
        default: 'delivery'
    },
    merchantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'RiderMerchant',
        default: null,
        index: true
    },
    merchantName: {
        type: String,
        default: '',
        trim: true
    },
    items: [{
        name: { type: String, required: true },
        price: { type: Number, default: 0 },
        qty: { type: Number, default: 1 }
    }],
    freeTextOrder: {
        type: String,
        default: '',
        trim: true
    },
    merchantStatus: {
        type: String,
        enum: ['none', 'pending_merchant', 'awaiting_customer_approval', 'awaiting_payment', 'payment_submitted', 'preparing', 'ready', 'rejected'],
        default: 'none',
        index: true
    },
    merchantRejectionReason: {
        type: String,
        default: '',
        trim: true
    },
    merchantProposalNote: {
        type: String,
        default: '',
        trim: true
    },
    proposedOrderAmount: {
        type: Number,
        default: null
    },
    paymentRequestedAt: {
        type: Date,
        default: null
    },
    prepMinutes: {
        type: Number,
        default: 0
    },
    dispatchAt: {
        type: Date,
        default: null
    },
    riderArrivedAt: {
        type: Date,
        default: null
    },
    paymentReference: {
        type: String,
        default: '',
        trim: true
    },
    paymentProofImage: {
        type: String,
        default: ''
    },
    stuckAlertSentAt: {
        type: Date,
        default: null
    },
    selfDeliveredByMerchant: {
        type: Boolean,
        default: false
    },
    customerRatingToMerchant: {
        stars: { type: Number, default: null },
        comment: { type: String, default: '', trim: true },
        ratedAt: { type: Date, default: null }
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
    pickupCoords: {
        type: coordsSchema,
        default: () => ({ lat: null, lng: null })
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
    dropoffCoords: {
        type: coordsSchema,
        default: () => ({ lat: null, lng: null })
    },
    customerId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'RiderCustomer',
        default: null,
        index: true
    },
    customerName: {
        type: String,
        default: '',
        trim: true
    },
    customerPhone: {
        type: String,
        required: [true, 'رقم موبايل العميل مطلوب'],
        trim: true,
        index: true
    },
    notes: {
        type: String,
        default: '',
        trim: true
    },
    // المسافة والتسعير الذكي والـ Boost
    distanceKm: {
        type: Number,
        default: 0,
        min: 0
    },
    minDeliveryFee: {
        type: Number,
        default: 35,
        min: 0
    },
    surchargeAmount: {
        type: Number,
        default: 0,
        min: 0
    },
    surchargeZoneName: {
        type: String,
        default: ''
    },
    boostCount: {
        type: Number,
        default: 0,
        min: 0
    },
    lastBoostAt: {
        type: Date,
        default: null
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
    cancelReason: { type: String, default: '' },
    customerRatingToRider: {
        stars: { type: Number, min: 1, max: 5, default: null },
        tags: { type: [String], default: [] },
        comment: { type: String, default: '', trim: true },
        ratedAt: { type: Date, default: null }
    },
    riderRatingToCustomer: {
        stars: { type: Number, min: 1, max: 5, default: null },
        comment: { type: String, default: '', trim: true },
        ratedAt: { type: Date, default: null }
    }
}, { timestamps: true });

deliveryOrderSchema.pre('save', function () {
    if (!this.orderCode) {
        const rand = Math.floor(1000 + Math.random() * 9000);
        const tsPart = String(Date.now()).slice(-3);
        this.orderCode = `RD-${tsPart}${rand}`;
    }
    if (!this.trackingToken) {
        this.trackingToken = crypto.randomBytes(8).toString('hex');
    }
});

deliveryOrderSchema.index({ city: 1, status: 1, boostCount: -1, createdAt: -1 });

export default mongoose.model('DeliveryOrder', deliveryOrderSchema);
