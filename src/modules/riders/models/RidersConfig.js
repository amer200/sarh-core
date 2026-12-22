// src/modules/riders/models/RidersConfig.js
import mongoose from 'mongoose';

const zoneSurchargeSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true },
    lat: { type: Number, required: true },
    lng: { type: Number, required: true },
    radiusKm: { type: Number, default: 3.5, min: 0.5 },
    surcharge: { type: Number, required: true, min: 0 }
}, { _id: false });

const DEFAULT_ASWAN_SURCHARGES = [
    { name: 'صحاري', lat: 24.0067, lng: 32.8511, radiusKm: 3.5, surcharge: 30 },
    { name: 'مطار أسوان', lat: 23.9644, lng: 32.8199, radiusKm: 4.0, surcharge: 50 }
];

const ridersConfigSchema = new mongoose.Schema({
    city: {
        type: String,
        default: 'aswan',
        unique: true,
        trim: true,
        lowercase: true
    },
    pricingModel: {
        type: String,
        enum: ['fixed_per_order', 'percentage', 'subscription'],
        default: 'fixed_per_order'
    },
    defaultPlatformFee: {
        type: Number,
        default: 0,
        min: 0
    },
    defaultDeliveryFee: {
        type: Number,
        default: 35,
        min: 0
    },
    // محرك التسعير الموحد للموتوسيكل
    pricePerKm: {
        type: Number,
        default: 10,
        min: 1
    },
    minDeliveryFee: {
        type: Number,
        default: 35,
        min: 5
    },
    roundStep: {
        type: Number,
        default: 5,
        min: 1
    },
    zoneSurcharges: {
        type: [zoneSurchargeSchema],
        default: () => DEFAULT_ASWAN_SURCHARGES
    },
    blockedPhones: {
        type: [String],
        default: []
    },
    allowAutoApprove: {
        type: Boolean,
        default: false
    },
    supportWhatsapp: {
        type: String,
        default: '01152306375'
    }
}, { timestamps: true });

export default mongoose.model('RidersConfig', ridersConfigSchema);
