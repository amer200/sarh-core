// src/modules/riders/models/WhatsAppBotSession.js
import mongoose from 'mongoose';

const whatsAppBotSessionSchema = new mongoose.Schema({
    phone: {
        type: String,
        required: true,
        unique: true,
        index: true,
        trim: true
    },
    senderRaw: {
        type: String,
        default: '',
        trim: true
    },
    customerName: {
        type: String,
        default: 'عميل واتساب',
        trim: true
    },
    step: {
        type: String,
        default: 'main_menu',
        trim: true
    },
    locationToken: {
        type: String,
        default: '',
        index: true
    },
    data: {
        type: mongoose.Schema.Types.Mixed,
        default: {}
    },
    expiresAt: {
        type: Date,
        required: true,
        index: { expireAfterSeconds: 0 }
    }
}, { timestamps: true });

export default mongoose.models.WhatsAppBotSession ||
    mongoose.model('WhatsAppBotSession', whatsAppBotSessionSchema);
