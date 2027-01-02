// src/modules/riders/models/RiderMerchant.js
import mongoose from 'mongoose';

const menuItemSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 },
    category: { type: String, default: 'عام', trim: true },
    description: { type: String, default: '', trim: true, maxlength: 240 },
    imageUrl: { type: String, default: '', trim: true },
    isAvailable: { type: Boolean, default: true }
}, { _id: false });

const riderMerchantSchema = new mongoose.Schema({
    name: {
        type: String,
        required: [true, 'اسم المطعم أو المحل مطلوب'],
        trim: true
    },
    category: {
        type: String,
        enum: ['restaurant', 'pharmacy', 'supermarket', 'cafe'],
        default: 'restaurant'
    },
    phone: {
        type: String,
        required: [true, 'رقم موبايل المحل مطلوب'],
        unique: true,
        trim: true,
        index: true
    },
    pinHash: {
        type: String,
        required: true
    },
    city: {
        type: String,
        default: 'aswan',
        lowercase: true,
        trim: true,
        index: true
    },
    address: {
        type: String,
        required: [true, 'عنوان المحل مطلوب'],
        trim: true
    },
    coords: {
        lat: { type: Number, default: 24.0889 },
        lng: { type: Number, default: 32.8998 }
    },
    isOpen: {
        type: Boolean,
        default: true
    },
    shiftEndsAt: {
        type: Date,
        default: null
    },
    whatsappWindowEndsAt: {
        type: Date,
        default: null
    },
    isActive: {
        type: Boolean,
        default: true,
        index: true
    },
    instapayHandle: {
        type: String,
        default: '',
        trim: true
    },
    walletPhone: {
        type: String,
        default: '',
        trim: true
    },
    ratingSum: {
        type: Number,
        default: 0
    },
    ratingCount: {
        type: Number,
        default: 0
    },
    ratingAvg: {
        type: Number,
        default: 5
    },
    menu: {
        type: [menuItemSchema],
        default: []
    },
    delayStrikes: {
        type: Number,
        default: 0
    },
    fcmToken: {
        type: String,
        default: null,
        trim: true
    }
}, { timestamps: true });

export default mongoose.model('RiderMerchant', riderMerchantSchema);
