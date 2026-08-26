import mongoose from 'mongoose';

// رصيد المتغير في الفرع
const branchStockSchema = new mongoose.Schema({
    branchId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'RetailBranch',
        required: true
    },
    quantity: {
        type: Number,
        default: 0,
        min: 0
    },
    lowStockAlert: {
        type: Number,
        default: 3
    }
}, { _id: false });

// تفاصيل كل مقاس ولون (Variant)
const variantSchema = new mongoose.Schema({
    sku: {
        type: String,
        required: true,
        trim: true
    },
    barcode: {
        type: String,
        required: true,
        trim: true
    },
    attributes: {
        size: { type: String, default: '' },
        color: { type: String, default: '' },
        material: { type: String, default: '' }
    },
    price: {
        type: Number,
        required: true,
        min: 0
    },
    costPrice: {
        type: Number,
        default: 0,
        min: 0
    },
    stockByBranch: [branchStockSchema],
    image: {
        type: String,
        default: ''
    },
    isActive: {
        type: Boolean,
        default: true
    }
});

const retailProductSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tenant',
        required: true,
        index: true
    },
    name: {
        type: String,
        required: true,
        trim: true
    },
    category: {
        type: String,
        default: 'ملابس عامة'
    },
    brand: {
        type: String,
        default: ''
    },
    description: {
        type: String,
        default: ''
    },
    hasVariants: {
        type: Boolean,
        default: true
    },
    basePrice: {
        type: Number,
        default: 0
    },
    baseCost: {
        type: Number,
        default: 0
    },
    // مصفوفة المقاسات والألوان مع الباركود والـ SKU
    variants: [variantSchema],
    images: [{ type: String }],
    isActive: {
        type: Boolean,
        default: true
    }
}, { timestamps: true });

retailProductSchema.index({ tenantId: 1, 'variants.barcode': 1 });
retailProductSchema.index({ tenantId: 1, 'variants.sku': 1 });

export default mongoose.model('RetailProduct', retailProductSchema);