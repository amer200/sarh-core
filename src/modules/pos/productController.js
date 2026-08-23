// src/modules/pos/productController.js
import Product from '../../models/Product.js';

// إضافة منتج جديد للمخزن
export const createProduct = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { name, barcode, category, costPrice, sellingPrice, taxRate, stockQuantity, minStockAlert, unit } = req.body;

        if (!name || sellingPrice === undefined) {
            return res.status(400).json({ error: 'اسم المنتج وسعر البيع مطلوبان' });
        }

        if (barcode) {
            const existing = await Product.findOne({ tenantId, barcode });
            if (existing) {
                return res.status(400).json({ error: 'الباركود مسجل لمنتج آخر مسبقاً' });
            }
        }

        const product = await Product.create({
            tenantId,
            name,
            barcode: barcode || Date.now().toString().slice(-8),
            category: category || 'عام',
            costPrice: Number(costPrice) || 0,
            sellingPrice: Number(sellingPrice),
            taxRate: taxRate !== undefined ? Number(taxRate) : 0.15,
            stockQuantity: Number(stockQuantity) || 0,
            minStockAlert: Number(minStockAlert) || 5,
            unit: unit || 'piece'
        });

        res.status(201).json({ status: 'success', message: 'تم إضافة المنتج للمخزن بنجاح', data: product });
    } catch (error) {
        res.status(500).json({ error: 'فشل في إضافة المنتج', details: error.message });
    }
};

// جلب المنتجات ونواقص المخزن والبحث بالباركود
export const getProducts = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { search, category, lowStock } = req.query;

        const filter = { tenantId, isActive: true };
        if (category) filter.category = category;
        if (lowStock === 'true') {
            filter.$expr = { $lte: ['$stockQuantity', '$minStockAlert'] };
        }
        if (search) {
            filter.$or = [
                { name: { $regex: search, $options: 'i' } },
                { barcode: { $regex: search, $options: 'i' } }
            ];
        }

        const products = await Product.find(filter).sort({ createdAt: -1 });

        res.status(200).json({ status: 'success', count: products.length, data: products });
    } catch (error) {
        res.status(500).json({ error: 'فشل في جلب المنتجات', details: error.message });
    }
};

// تعديل كمية المخزون (تسويه مخزنية / إضافة شحنة)
export const updateStock = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { productId, adjustmentQuantity, reason } = req.body;

        const product = await Product.findOne({ _id: productId, tenantId });
        if (!product) {
            return res.status(404).json({ error: 'المنتج غير موجود' });
        }

        product.stockQuantity += Number(adjustmentQuantity);
        if (product.stockQuantity < 0) product.stockQuantity = 0;
        await product.save();

        res.status(200).json({ status: 'success', message: 'تم تحديث المخزون بنجاح', data: product });
    } catch (error) {
        res.status(500).json({ error: 'فشل في تعديل المخزون', details: error.message });
    }
};