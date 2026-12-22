// src/modules/riders/models/RidersConfig.js
import mongoose from 'mongoose';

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
        default: 25,
        min: 0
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
