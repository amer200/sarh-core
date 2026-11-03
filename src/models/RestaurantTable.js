// src/models/RestaurantTable.js
import mongoose from 'mongoose';

const restaurantTableSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    tableNumber: {
        type: String,
        required: true,
        trim: true
    },
    section: {
        type: String,
        default: 'الصالة الداخلية' // الصالة الداخلية، التراس، VIP، العائلات
    },
    capacity: {
        type: Number,
        default: 4
    },
    status: {
        type: String,
        enum: ['available', 'occupied'],
        default: 'available',
        index: true
    },
    activeOrderId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Order',
        default: null
    },
    openedAt: {
        type: Date,
        default: null
    }
}, { timestamps: true });

restaurantTableSchema.index({ tenantId: 1, tableNumber: 1 }, { unique: true });

export default mongoose.models.RestaurantTable || mongoose.model('RestaurantTable', restaurantTableSchema);