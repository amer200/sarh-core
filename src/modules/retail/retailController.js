import RetailBranch from './models/RetailBranch.js';
import RetailProduct from './models/RetailProduct.js';
import RetailTransfer from './models/RetailTransfer.js';
import RetailSale from './models/RetailSale.js';
import RetailShift from './models/RetailShift.js';
import mongoose from 'mongoose';

// ----------------------------------------------------
// 1. إدارة فروع التجزئة (Retail Branches)
// ----------------------------------------------------

export const getBranches = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        let branches = await RetailBranch.find({ tenantId, isActive: true }).sort({ isMain: -1, createdAt: 1 });

        // إنشاء فرع رئيسي تلقائياً إذا لم تكن هناك فروع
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

        // ضمان وجود فرع رئيسي للمنشأة دائماً كمرجعية للمخزون
        const existingMain = await RetailBranch.findOne({ tenantId, isMain: true });
        if (!existingMain && !isMain) {
            await RetailBranch.create({
                tenantId,
                name: 'الفرع الرئيسي والمستودع',
                code: 'MAIN',
                isMain: true
            });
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

        // تعيين الفرع الافتراضي للمخزون الأولي (الفرع الرئيسي والمستودع)
        let targetBranchId = initialBranchId;
        if (!targetBranchId) {
            let mainBranch = await RetailBranch.findOne({ tenantId, isMain: true });
            if (!mainBranch) {
                mainBranch = await RetailBranch.findOne({ tenantId }).sort({ createdAt: 1 });
            }
            if (!mainBranch) {
                mainBranch = await RetailBranch.create({
                    tenantId,
                    name: 'الفرع الرئيسي والمستودع',
                    code: 'MAIN',
                    isMain: true
                });
            }
            targetBranchId = mainBranch._id;
        }

        const generatedVariants = [];
        const baseCode = Math.floor(100000 + Math.random() * 900000);
        let variantCounter = 1;

        const sizeList = (sizes && sizes.length > 0) ? sizes : ['Standard'];
        const colorList = (colors && colors.length > 0) ? colors : ['Standard'];

        for (const size of sizeList) {
            for (const color of colorList) {
                const brandCode = brand ? brand.slice(0, 3).toUpperCase() : 'SRH';
                const colorCode = color.replace(/\s+/g, '').slice(0, 3);
                const sku = `${brandCode}-${baseCode}-${colorCode}-${size}`.toUpperCase();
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

export const getRetailProducts = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { search, category } = req.query;

        let filter = { tenantId, isActive: true };
        if (category && category !== 'الكل') filter.category = category;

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

        if (!transferId) return res.status(400).json({ error: 'معرّف إذن التحويل مطلوب' });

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
            message: 'تم استلام البضاعة وإضافتها لرصيد الفرع بنجاح',
            data: transfer
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل استلام التحويل', details: error.message });
    }
};

// ----------------------------------------------------
// 4. مبيعات كاشير التجزئة والملابس
// ----------------------------------------------------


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

// ====================================================
// إدارة ورديات التجزئة (Retail Shifts)
// ====================================================

export const openRetailShift = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { branchId, openingCash = 0 } = req.body;

        if (!branchId) {
            return res.status(400).json({ error: 'يرجى تحديد الفرع لفتح الوردية' });
        }

        const existingShift = await RetailShift.findOne({ tenantId, branchId, status: 'open' });
        if (existingShift) {
            return res.status(200).json({ status: 'success', data: existingShift });
        }

        const count = await RetailShift.countDocuments({ tenantId });
        const shiftNumber = `RSH-${String(count + 1).padStart(4, '0')}`;

        const shift = await RetailShift.create({
            tenantId,
            branchId,
            cashierId: req.user._id,
            cashierName: req.user.name || 'كاشير التجزئة',
            shiftNumber,
            openingCash: Number(openingCash) || 0,
            expectedCash: Number(openingCash) || 0,
            status: 'open'
        });

        res.status(201).json({ status: 'success', data: shift });
    } catch (error) {
        res.status(500).json({ error: 'فشل فتح وردية التجزئة', details: error.message });
    }
};

export const getCurrentRetailShift = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { branchId } = req.query;

        const filter = { tenantId, status: 'open' };
        if (branchId) filter.branchId = branchId;

        const shift = await RetailShift.findOne(filter);
        res.status(200).json({ status: 'success', data: shift || null });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب الوردية الحالية', details: error.message });
    }
};

export const closeRetailShift = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { shiftId, actualCash = 0, notes = '' } = req.body;

        const shift = await RetailShift.findOne({ _id: shiftId, tenantId, status: 'open' });
        if (!shift) {
            return res.status(404).json({ error: 'الوردية غير موجودة أو تم إغلاقها مسبقاً' });
        }

        const actual = Number(actualCash) || 0;
        const difference = actual - (shift.expectedCash || 0);

        shift.actualCash = actual;
        shift.difference = Number(difference.toFixed(2));
        shift.notes = notes;
        shift.status = 'closed';
        shift.closedAt = new Date();
        await shift.save();

        res.status(200).json({
            status: 'success',
            message: 'تم إغلاق الوردية وإصدار تقرير جرد التجزئة بنجاح',
            data: shift
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل إغلاق وردية التجزئة', details: error.message });
    }
};

// ====================================================
// مبيعات كاشير التجزئة مع الـ Atomic Rollback والربط بالشيفت
// ====================================================

export const checkoutRetailSale = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { branchId, items, paymentMethod = 'cash', discountAmount = 0, customerPhone } = req.body;

        if (!branchId || !items || items.length === 0) {
            return res.status(400).json({ error: 'السلة فارغة أو لم يتم تحديد الفرع' });
        }

        const branchObjId = mongoose.Types.ObjectId.isValid(branchId) ? new mongoose.Types.ObjectId(branchId) : branchId;

        // فحص وجود وردية مفتوحة للكاشير في هذا الفرع
        const activeShift = await RetailShift.findOne({ tenantId, branchId: branchObjId, status: 'open' });
        if (!activeShift) {
            return res.status(400).json({ error: 'يجب فتح وردية كاشير في هذا الفرع قبل بدء البيع' });
        }

        const invoiceNumber = `RET-${Date.now().toString().slice(-6)}-${Math.floor(1000 + Math.random() * 9000)}`;

        let subtotal = 0;
        const processedItems = [];
        const deductedVariants = [];

        for (const item of items) {
            const qty = Number(item.quantity);
            const productObjId = mongoose.Types.ObjectId.isValid(item.productId) ? new mongoose.Types.ObjectId(item.productId) : item.productId;
            const variantObjId = mongoose.Types.ObjectId.isValid(item.variantId) ? new mongoose.Types.ObjectId(item.variantId) : item.variantId;

            // خصم ذري مباشر من المتغير داخل الفرع مع Cast صريح للـ ArrayFilters
            const updatedProduct = await RetailProduct.findOneAndUpdate({
                _id: productObjId,
                tenantId,
                'variants._id': variantObjId,
                'variants.stockByBranch': {
                    $elemMatch: {
                        branchId: branchObjId,
                        quantity: { $gte: qty }
                    }
                }
            }, {
                $inc: {
                    'variants.$[v].stockByBranch.$[b].quantity': -qty
                }
            }, {
                arrayFilters: [
                    { 'v._id': variantObjId },
                    { 'b.branchId': branchObjId }
                ],
                new: true
            });

            // تراجع فوري عن الأصناف السابقة عند العجز
            if (!updatedProduct) {
                for (const rollback of deductedVariants) {
                    await RetailProduct.updateOne({
                        _id: rollback.productId,
                        tenantId
                    }, {
                        $inc: {
                            'variants.$[v].stockByBranch.$[b].quantity': rollback.qty
                        }
                    }, {
                        arrayFilters: [
                            { 'v._id': rollback.variantId },
                            { 'b.branchId': branchObjId }
                        ]
                    });
                }

                return res.status(400).json({
                    error: `الرصيد غير كافٍ في الفرع للصنف: ${item.name} (${item.size || ''} - ${item.color || ''})`
                });
            }

            deductedVariants.push({
                productId: productObjId,
                variantId: variantObjId,
                qty
            });

            const itemTotal = Number(item.unitPrice) * qty;
            subtotal += itemTotal;

            processedItems.push({
                productId: productObjId,
                variantId: variantObjId,
                name: item.name,
                brand: item.brand || '',
                sku: item.sku,
                barcode: item.barcode,
                size: item.size,
                color: item.color,
                unitPrice: item.unitPrice,
                quantity: qty,
                totalPrice: itemTotal
            });
        }

        const discount = Number(discountAmount) || 0;
        const grandTotal = Math.max(0, subtotal - discount);

        const sale = await RetailSale.create({
            tenantId,
            branchId: branchObjId,
            shiftId: activeShift._id,
            invoiceNumber,
            items: processedItems,
            subtotal,
            discountAmount: discount,
            grandTotal,
            paymentMethod,
            customerPhone: customerPhone || '',
            cashierId: req.user ? req.user._id : null
        });

        // ترحيل الإيراد للوردية المفتوحة
        if (paymentMethod === 'cash') {
            activeShift.cashSales = (activeShift.cashSales || 0) + grandTotal;
            activeShift.expectedCash = (activeShift.expectedCash || 0) + grandTotal;
        } else if (paymentMethod === 'card') {
            activeShift.cardSales = (activeShift.cardSales || 0) + grandTotal;
        } else if (paymentMethod === 'instapay') {
            activeShift.instapaySales = (activeShift.instapaySales || 0) + grandTotal;
        }
        activeShift.totalSales = (activeShift.totalSales || 0) + grandTotal;
        await activeShift.save();

        res.status(201).json({
            status: 'success',
            message: 'تم إتمام عملية البيع وخصم المخزون بنجاح',
            data: sale
        });
    } catch (error) {
        console.error('checkoutRetailSale Error:', error);
        res.status(500).json({ error: 'فشل إتمام البيع', details: error.message });
    }
};