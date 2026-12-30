import mongoose from 'mongoose';

const whatsAppMessageLogSchema = new mongoose.Schema(
    {
        direction: {
            type: String,
            enum: ['in', 'out'],
            required: true,
            index: true
        },
        phone: {
            type: String,
            default: '',
            index: true
        },
        contactName: {
            type: String,
            default: ''
        },
        messageType: {
            type: String,
            enum: ['text', 'image', 'interactive', 'audio', 'video', 'document', 'button', 'template', 'other'],
            default: 'text'
        },
        body: {
            type: String,
            default: ''
        },
        mediaId: {
            type: String,
            default: ''
        },
        mediaMimeType: {
            type: String,
            default: ''
        },
        createdAt: {
            type: Date,
            default: Date.now,
            expires: 60 * 60 * 24 * 30 // حذف تلقائي بعد 30 يوم
        }
    },
    { versionKey: false }
);

whatsAppMessageLogSchema.index({ createdAt: -1 });

const WhatsAppMessageLog = mongoose.models.WhatsAppMessageLog || mongoose.model('WhatsAppMessageLog', whatsAppMessageLogSchema);

export default WhatsAppMessageLog;
