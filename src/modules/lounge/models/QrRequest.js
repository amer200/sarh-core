// src/modules/lounge/models/QrRequest.js
import mongoose from 'mongoose';

const qrRequestItemSchema = new mongoose.Schema(
    {
        productId: { type: mongoose.Schema.Types.ObjectId, ref: 'LoungeProduct', default: null },
        name: { type: String, required: true, trim: true },
        price: { type: Number, required: true, min: 0 },
        qty: { type: Number, required: true, min: 1, max: 50 }
    },
    { _id: false }
);

const qrRequestSchema = new mongoose.Schema(
    {
        tenantId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Tenant',
            required: true,
            index: true
        },
        roomId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'LoungeRoom',
            required: true,
            index: true
        },
        roomName: { type: String, required: true, trim: true },
        sessionId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'LoungeSession',
            default: null
        },
        type: {
            type: String,
            enum: ['order', 'waiter', 'bill', 'controller', 'message'],
            required: true
        },
        items: [qrRequestItemSchema],
        message: { type: String, default: '', trim: true, maxlength: 200 },
        status: {
            type: String,
            enum: ['pending', 'accepted', 'rejected'],
            default: 'pending',
            index: true
        },
        handledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        handledAt: { type: Date, default: null }
    },
    { timestamps: true }
);

qrRequestSchema.index({ tenantId: 1, status: 1, createdAt: 1 });

export default mongoose.model('QrRequest', qrRequestSchema);
