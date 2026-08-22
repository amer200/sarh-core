// src/models/AppModule.js
import mongoose from 'mongoose';

const appModuleSchema = new mongoose.Schema({
    moduleKey: {
        type: String,
        required: true,
        unique: true, // مثل: 'shipping', 'pos', 'playstation', 'pharmacy', 'hotel'
        trim: true,
        lowercase: true
    },
    name: {
        type: String,
        required: true // مثل: "إدارة الشحن والعمليات اللوجستية"
    },
    description: {
        type: String,
        required: true
    },
    category: {
        type: String,
        default: 'business'
    },
    iconName: {
        type: String,
        default: 'Store' // اسم أيقونة Lucide للواجهة
    },
    features: [{
        type: String
    }],
    pricing: {
        monthly: {
            SAR: { type: Number, required: true },
            EGP: { type: Number, required: true }
        },
        yearly: {
            SAR: { type: Number, required: true },
            EGP: { type: Number, required: true }
        }
    },
    affiliateCommissionRate: {
        type: Number,
        default: 0.25 // 25% عمولة افتراضية مع إمكانية تخصيصها لكل نظام
    },
    isActive: {
        type: Boolean,
        default: true
    },
    isPopular: {
        type: Boolean,
        default: false
    }
}, { timestamps: true });

const AppModule = mongoose.model('AppModule', appModuleSchema);
export default AppModule;