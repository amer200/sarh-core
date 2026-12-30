// src/modules/riders/models/RiderCustomer.js
import mongoose from 'mongoose';

const savedAddressSchema = new mongoose.Schema({
    label: { type: String, required: true, trim: true },
    address: { type: String, required: true, trim: true },
    coords: {
        lat: { type: Number, default: null },
        lng: { type: Number, default: null }
    }
}, { _id: false });

const riderCustomerSchema = new mongoose.Schema({
    name: {
        type: String,
        required: [true, 'الاسم مطلوب'],
        trim: true
    },
    phone: {
        type: String,
        required: [true, 'رقم الموبايل مطلوب'],
        unique: true,
        trim: true,
        index: true
    },
    pinHash: {
        type: String,
        required: true
    },
    accountType: {
        type: String,
        enum: ['customer', 'merchant'],
        default: 'customer'
    },
    city: {
        type: String,
        default: 'aswan',
        trim: true,
        lowercase: true,
        index: true
    },
    savedAddresses: {
        type: [savedAddressSchema],
        default: []
    },
    status: {
        type: String,
        enum: ['active', 'blocked'],
        default: 'active',
        index: true
    },
    lastLoginAt: {
        type: Date,
        default: null
    },
    ratingSum: { type: Number, default: 0 },
    ratingCount: { type: Number, default: 0 },
    ratingAvg: { type: Number, default: 5.0 },
    fcmToken: { type: String, default: null, trim: true },
    webPushSubscription: { type: mongoose.Schema.Types.Mixed, default: null },
    whatsappWindowEndsAt: { type: Date, default: null },
    whatsappReplyTarget: { type: mongoose.Schema.Types.Mixed, default: null }
}, { timestamps: true });

export default mongoose.model('RiderCustomer', riderCustomerSchema);
