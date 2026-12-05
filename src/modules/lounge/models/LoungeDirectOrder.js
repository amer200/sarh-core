// src/modules/lounge/models/LoungeDirectOrder.js
import mongoose from 'mongoose';

const directOrderItemSchema = new mongoose.Schema({
    productId: { type: mongoose.Schema.Types.Mixed, default: null },
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 },
    qty: { type: Number, required: true, min: 1 },
    lineTotal: { type: Number, required: true, min: 0 }
}, { _id: false });

const loungeDirectOrderSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    shiftId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'LoungeShift',
        required: true,
        index: true
    },
    items: { type: [directOrderItemSchema], required: true },
    totalAmount: { type: Number, required: true, min: 0 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
}, { timestamps: true });

loungeDirectOrderSchema.index({ tenantId: 1, createdAt: -1 });

export default mongoose.model('LoungeDirectOrder', loungeDirectOrderSchema);
