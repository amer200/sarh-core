// src/modules/lounge/models/LoungeProduct.js
import mongoose from 'mongoose';

const loungeProductSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true },
    type: { type: String, enum: ['order', 'penalty'], default: 'order' },
    isCountable: { type: Boolean, default: false },
    stock: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true }
}, { timestamps: true });

loungeProductSchema.index({ tenantId: 1, name: 1 });

export default mongoose.model('LoungeProduct', loungeProductSchema);