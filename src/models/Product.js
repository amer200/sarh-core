// src/models/Product.js
import mongoose from 'mongoose';

const productSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    name: {
        type: String,
        required: [true, 'اسم المنتج مطلوب'],
        trim: true
    },
    barcode: {
        type: String,
        index: true,
        trim: true
    },
    category: {
        type: String,
        default: 'عام',
        trim: true
    },
    costPrice: {
        type: Number,
        default: 0 // سعر التكلفة لحساب هامش الربح
    },
    sellingPrice: {
        type: Number,
        required: [true, 'سعر البيع مطلوب']
    },
    taxRate: {
        type: Number,
        default: 0.15 // ضريبة القيمة المضافة 15% افتراضياً
    },
    stockQuantity: {
        type: Number,
        required: true,
        default: 0
    },
    minStockAlert: {
        type: Number,
        default: 5 // حد إعادة الطلب للتنبيه بنواقص المخزن
    },
    unit: {
        type: String,
        default: 'piece' // piece, kg, box...
    },
    isActive: {
        type: Boolean,
        default: true
    }
}, { timestamps: true });

// مركب للبحث السريع داخل المنشأة الواحدة
productSchema.index({ tenantId: 1, barcode: 1 });
productSchema.index({ tenantId: 1, name: 'text' });

const Product = mongoose.model('Product', productSchema);
export default Product;