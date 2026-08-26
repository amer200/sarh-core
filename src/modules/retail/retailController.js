import RetailBranch from './models/RetailBranch.js';
import RetailProduct from './models/RetailProduct.js';
import RetailTransfer from './models/RetailTransfer.js';
import RetailSale from './models/RetailSale.js';
// ----------------------------------------------------
// 1. إدارة فروع التجزئة (Retail Branches)
// ----------------------------------------------------

export const getBranches = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        let branches = await RetailBranch.find({ tenantId, isActive: true }).sort({ isMain: -1, createdAt: 1 });

        // إنشاء فرع رئيسي تلقائياً إذا لم يكن هناك فروع
        if (branches.length === 0) {
            const defaultBranch = await RetailBranch.create({
                tenantId,
                name: 'الفرع الرئيسي والمستودع',
                code: 'MAIN',
                isMain: true
            });
            branches = [defaultBranch];
        }

        res.status(200).json({ status: 'success', data: branches });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب الفروع', details: error.message });
    }
};

export const createBranch = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { name, code, address, phone, isMain } = req.body;

        if (!name || !code) {
            return res.status(400).json({ error: 'يرجى كتابة اسم الفرع وكود الفرع' });
        }

        if (isMain) {
            await RetailBranch.updateMany({ tenantId }, { isMain: false });
        }

        const branch = await RetailBranch.create({
            tenantId,
            name,
            code: code.trim().toUpperCase(),
            address: address || '',
            phone: phone || '',
            isMain: !!isMain
        });

        res.status(201).json({ status: 'success', message: 'تم إنشاء الفرع بنجاح', data: branch });
    } catch (error) {
        res.status(500).json({ error: 'فشل إنشاء الفرع', details: error.message });
    }
};

// ----------------------------------------------------
// 2. محرك منتجات الملابس وتوليد مصفوفة المقاسات والألوان
// ----------------------------------------------------

export const createMatrixProduct = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const {
            name,
            category,
            brand,
            description,
            sizes,
            colors,
            price,
            costPrice,
            initialBranchId,
            initialStockPerVariant
        } = req.body;

        if (!name || !price) {
            return res.status(400).json({ error: 'يرجى إدخال اسم الموديل والسعر الأساسي' });
        }

        // تعيين الفرع الافتراضي للمخزون الأولي
        let targetBranchId = initialBranchId;
        if (!targetBranchId) {
            const mainBranch = await RetailBranch.findOne({ tenantId, isMain: true });
            targetBranchId = mainBranch ? mainBranch._id : null;
        }

        const generatedVariants = [];
        const baseCode = Math.floor(100000 + Math.random() * 900000);
        let variantCounter = 1;

        const sizeList = (sizes && sizes.length > 0) ? sizes : ['Standard'];
        const colorList = (colors && colors.length > 0) ? colors : ['Standard'];

        for (const size of sizeList) {
            for (const color of colorList) {
                // توليد SKU تلقائي: مثال (ZRA-582910-BLK-XL)
                const brandCode = brand ? brand.slice(0, 3).toUpperCase() : 'SRH';
                const colorCode = color.replace(/\s+/g, '').slice(0, 3);
                const sku = `${brandCode}-${baseCode}-${colorCode}-${size}`.toUpperCase();

                // توليد باركود فريد متوافق مع الماسحات الضوئية
                const barcode = `28${baseCode}${String(variantCounter).padStart(4, '0')}`;

                generatedVariants.push({
                    sku,
                    barcode,
                    attributes: { size, color },
                    price: Number(price),
                    costPrice: Number(costPrice || 0),
                    stockByBranch: targetBranchId ? [{
                        branchId: targetBranchId,
                        quantity: Number(initialStockPerVariant || 0),
                        lowStockAlert: 3
                    }] : []
                });

                variantCounter++;
            }
        }

        const product = await RetailProduct.create({
            tenantId,
            name,
            category: category || 'ملابس رجالي',
            brand: brand || '',
            description: description || '',
            hasVariants: true,
            basePrice: Number(price),
            baseCost: Number(costPrice || 0),
            variants: generatedVariants
        });

        res.status(201).json({
            status: 'success',
            message: `تم إنشاء الموديل وتوليد ${generatedVariants.length} مقاس/لون بباركود و SKU مستقل`,
            data: product
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل إنشاء صنف الملابس', details: error.message });
    }
};

// جلب كافة منتجات التجزئة مع فلاتر البحث والفرع
export const getRetailProducts = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { search, category, branchId } = req.query;

        let filter = { tenantId, isActive: true };

        if (category && category !== 'الكل') {
            filter.category = category;
        }

        if (search) {
            filter.$or = [
                { name: { $regex: search, $options: 'i' } },
                { brand: { $regex: search, $options: 'i' } },
                { 'variants.sku': { $regex: search, $options: 'i' } },
                { 'variants.barcode': { $regex: search, $options: 'i' } }
            ];
        }

        const products = await RetailProduct.find(filter).sort({ createdAt: -1 });

        res.status(200).json({ status: 'success', data: products });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب المنتجات', details: error.message });
    }
};

// ----------------------------------------------------
// 3. مناقلات المخزون بين الفروع (Stock Transfers)
// ----------------------------------------------------

export const getTransfers = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const transfers = await RetailTransfer.find({ tenantId })
            .populate('fromBranch', 'name code')
            .populate('toBranch', 'name code')
            .sort({ createdAt: -1 });

        res.status(200).json({ status: 'success', data: transfers });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب التحويلات', details: error.message });
    }
};

export const dispatchTransfer = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { fromBranchId, toBranchId, items, notes } = req.body;

        if (!fromBranchId || !toBranchId || !items || items.length === 0) {
            return res.status(400).json({ error: 'يرجى تحديد فرع المصدر، الفرع المستلم، والأصناف المراد نقلها' });
        }

        if (String(fromBranchId) === String(toBranchId)) {
            return res.status(400).json({ error: 'لا يمكن التحويل لنفس الفرع' });
        }

        const transferCount = await RetailTransfer.countDocuments({ tenantId });
        const transferNumber = `TRF-${String(transferCount + 1).padStart(5, '0')}`;

        // خصم الكميات من فرع المصدر
        for (const item of items) {
            const product = await RetailProduct.findOne({ _id: item.productId, tenantId });
            if (!product) continue;

            const variant = product.variants.id(item.variantId);
            if (variant) {
                const branchStock = variant.stockByBranch.find(s => String(s.branchId) === String(fromBranchId));
                if (!branchStock || branchStock.quantity < item.quantitySent) {
                    return res.status(400).json({
                        error: `الرصيد غير كافٍ في الفرع المرسل للصنف: ${item.productName} (${variant.attributes.size} - ${variant.attributes.color})`
                    });
                }
                branchStock.quantity -= Number(item.quantitySent);
                await product.save();
            }
        }

        const transfer = await RetailTransfer.create({
            tenantId,
            transferNumber,
            fromBranch: fromBranchId,
            toBranch: toBranchId,
            items,
            notes: notes || '',
            status: 'in_transit',
            dispatchedBy: req.user ? req.user._id : null,
            dispatchedAt: new Date()
        });

        res.status(201).json({
            status: 'success',
            message: `تم إصدار إذن التحويل ${transferNumber} وتحويل الشحنة إلى (في الطريق)`,
            data: transfer
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل إصدار التحويل', details: error.message });
    }
};

export const receiveTransfer = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { transferId } = req.body;

        const transfer = await RetailTransfer.findOne({ _id: transferId, tenantId });
        if (!transfer) return res.status(404).json({ error: 'إذن التحويل غير موجود' });
        if (transfer.status !== 'in_transit') {
            return res.status(400).json({ error: 'الشحنة ليست في حالة انتظار الاستلام' });
        }

        // إضافة الكميات لرصيد الفرع المستلم
        for (const item of transfer.items) {
            item.quantityReceived = item.quantitySent;

            const product = await RetailProduct.findOne({ _id: item.productId, tenantId });
            if (!product) continue;

            const variant = product.variants.id(item.variantId);
            if (variant) {
                let branchStock = variant.stockByBranch.find(s => String(s.branchId) === String(transfer.toBranch));
                if (branchStock) {
                    branchStock.quantity += Number(item.quantitySent);
                } else {
                    variant.stockByBranch.push({
                        branchId: transfer.toBranch,
                        quantity: Number(item.quantitySent),
                        lowStockAlert: 3
                    });
                }
                await product.save();
            }
        }

        transfer.status = 'completed';
        transfer.receivedBy = req.user ? req.user._id : null;
        transfer.receivedAt = new Date();
        await transfer.save();

        res.status(200).json({
            status: 'success',
            message: `تم استلام البضاعة وإضافتها لرصيد الفرع بنجاح`,
            data: transfer
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل استلام التحويل', details: error.message });
    }
};
// 4. إتمام عملية بيع ملابس وتجزئة وخصم المخزون من الفرع
export const checkoutRetailSale = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { branchId, items, paymentMethod, discountAmount = 0, customerPhone } = req.body;

        if (!branchId || !items || items.length === 0) {
            return res.status(400).json({ error: 'السلة فارغة أو لم يتم تحديد الفرع' });
        }

        // توليد رقم فاتورة التجزئة
        const salesCount = await RetailSale.countDocuments({ tenantId });
        const invoiceNumber = `RET-${String(salesCount + 1).padStart(6, '0')}`;

        let subtotal = 0;
        const processedItems = [];

        // فحص المخزون وخصم الكمية من المقاس واللون المختار في هذا الفرع
        for (const item of items) {
            const product = await RetailProduct.findOne({ _id: item.productId, tenantId });
            if (!product) {
                return res.status(404).json({ error: `المنتج غير موجود: ${item.name}` });
            }

            const variant = product.variants.id(item.variantId);
            if (!variant) {
                return res.status(404).json({ error: `المقاس/اللون غير متوفر للصنف: ${item.name}` });
            }

            const branchStock = variant.stockByBranch.find(s => String(s.branchId) === String(branchId));
            if (!branchStock || branchStock.quantity < item.quantity) {
                return res.status(400).json({
                    error: `المخزون غير كافٍ في الفرع للصنف: ${product.name} (مقاس: ${variant.attributes.size} - لون: ${variant.attributes.color})`
                });
            }

            // خصم الكمية من المخزون
            branchStock.quantity -= Number(item.quantity);
            await product.save();

            const itemTotal = Number(variant.price) * Number(item.quantity);
            subtotal += itemTotal;

            processedItems.push({
                productId: product._id,
                variantId: variant._id,
                name: product.name,
                brand: product.brand || '',
                sku: variant.sku,
                barcode: variant.barcode,
                size: variant.attributes.size,
                color: variant.attributes.color,
                unitPrice: variant.price,
                quantity: Number(item.quantity),
                totalPrice: itemTotal
            });
        }

        const discount = Number(discountAmount) || 0;
        const grandTotal = Math.max(0, subtotal - discount);

        const sale = await RetailSale.create({
            tenantId,
            branchId,
            invoiceNumber,
            items: processedItems,
            subtotal,
            discountAmount: discount,
            grandTotal,
            paymentMethod: paymentMethod || 'cash',
            customerPhone: customerPhone || '',
            cashierId: req.user ? req.user._id : null
        });

        res.status(201).json({
            status: 'success',
            message: 'تم إتمام عملية البيع وخصم المخزون بنجاح',
            data: sale
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل إتمام البيع', details: error.message });
    }
};

// 5. جلب تقارير وسجل مبيعات التجزئة
export const getRetailSalesHistory = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { branchId, limit = 50 } = req.query;

        let filter = { tenantId };
        if (branchId) filter.branchId = branchId;

        const sales = await RetailSale.find(filter)
            .populate('branchId', 'name code')
            .sort({ createdAt: -1 })
            .limit(Number(limit));

        res.status(200).json({ status: 'success', data: sales });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب المبيعات', details: error.message });
    }
};