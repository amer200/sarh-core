// src/modules/pos/posController.js
import Order from '../../models/Order.js';
import Product from '../../models/Product.js';
import Shift from '../../models/Shift.js';
import RestaurantTable from '../../models/RestaurantTable.js';
import { generateZatcaTlvBase64 } from '../../utils/zatcaTlv.js';

// =========================================================================
// 1. إنشاء فاتورة بيع جديدة + خصم المخزن الذري + ربط الطاولات والدليفري + تشفير ZATCA
// =========================================================================
export const createSaleOrder = async(req, res) => {
    try {
        const tenant = req.tenant;
        const tenantId = tenant._id;
        const {
            items,
            orderType = 'takeaway', // 'takeaway' | 'dine_in' | 'delivery'
            tableId,
            tableNumber,
            deliveryInfo,
            paymentMethod = 'cash',
            paidAmount = 0,
            discount = 0,
            customer,
            cashierName,
            isHold = false // لو true يُحفظ كطلب معلق (صالة أو دليفري)
        } = req.body;

        if (!items || items.length === 0) {
            return res.status(400).json({ error: 'سلة الطلب فارغة' });
        }

        const activeShift = await Shift.findOne({ tenantId, status: 'open' });
        if (!activeShift) {
            return res.status(400).json({ error: 'يجب فتح وردية كاشير أولاً' });
        }

        let subtotal = 0;
        let totalTax = 0;
        const orderItems = [];
        const deductedProducts = [];

        // 1. الخصم الذري للمخزون مع دعم الـ Rollback في حال العجز
        for (const item of items) {
            const updatedProduct = await Product.findOneAndUpdate({
                _id: item.productId,
                tenantId,
                stockQuantity: { $gte: Number(item.quantity) }
            }, {
                $inc: { stockQuantity: -Number(item.quantity) }
            }, { new: true });

            if (!updatedProduct) {
                for (const rollback of deductedProducts) {
                    await Product.findByIdAndUpdate(rollback.id, {
                        $inc: { stockQuantity: rollback.qty }
                    });
                }
                const checkProd = await Product.findById(item.productId);
                return res.status(400).json({
                    error: `الرصيد غير كافٍ للصنف [${checkProd ? checkProd.name : 'منتج'}]`
                });
            }

            deductedProducts.push({ id: updatedProduct._id, qty: Number(item.quantity) });

            // احتساب إضافات الصنف (Modifiers) إن وُجدت
            const itemModifiers = Array.isArray(item.modifiers) ? item.modifiers : [];
            const modifiersTotal = itemModifiers.reduce((acc, m) => acc + (Number(m.price) || 0), 0);
            const unitWithModifiers = updatedProduct.sellingPrice + modifiersTotal;
            const itemTotal = unitWithModifiers * item.quantity;

            const effectiveTaxRate = tenant.taxRate !== undefined ? (tenant.taxRate / 100) : (updatedProduct.taxRate || 0.15);
            const itemTax = itemTotal * effectiveTaxRate;

            subtotal += itemTotal;
            totalTax += itemTax;

            orderItems.push({
                productId: updatedProduct._id,
                name: updatedProduct.name,
                unitPrice: updatedProduct.sellingPrice,
                costPrice: updatedProduct.costPrice || 0,
                quantity: item.quantity,
                notes: item.notes || '',
                modifiers: itemModifiers,
                totalPrice: itemTotal
            });
        }

        const deliveryFee = (orderType === 'delivery' && deliveryInfo && deliveryInfo.deliveryFee) ?
            Number(deliveryInfo.deliveryFee) :
            0;
        const netSubtotal = subtotal - (Number(discount) || 0);
        const finalTotal = Number((netSubtotal + totalTax + deliveryFee).toFixed(2));

        const invoiceNumber = `POS-${Date.now().toString().slice(-6)}`;
        const invoiceDate = new Date();

        // 2. حل معرّف الطاولة تلقائياً من اسمها ورقمها في حال لم يُرسل tableId صراحة
        let resolvedTableId = tableId || null;
        if (orderType === 'dine_in' && !resolvedTableId && tableNumber) {
            const matchedTable = await RestaurantTable.findOne({
                tenantId,
                tableNumber: String(tableNumber).trim()
            });
            if (matchedTable) {
                resolvedTableId = matchedTable._id;
            }
        }

        // 3. تحديد ما إذا كان الطلب سيدفع فوراً أم سيبقى مفتوحاً معلقاً
        const isPaidNow = !isHold && (orderType === 'takeaway' || paidAmount >= finalTotal);

        const order = await Order.create({
            tenantId,
            shiftId: activeShift._id,
            invoiceNumber,
            orderType,
            orderStatus: isPaidNow ? 'completed' : 'open',
            tableId: orderType === 'dine_in' ? resolvedTableId : null,
            tableNumber: orderType === 'dine_in' ? (tableNumber || '') : '',
            deliveryInfo: orderType === 'delivery' ? deliveryInfo : undefined,
            createdAt: invoiceDate,
            items: orderItems,
            financials: {
                subtotal: netSubtotal,
                taxAmount: Number(totalTax.toFixed(2)),
                discount: Number(discount) || 0,
                deliveryFee,
                totalAmount: finalTotal,
                paymentMethod: isPaidNow ? paymentMethod : 'unpaid',
                paidCash: (isPaidNow && paymentMethod === 'cash') ? (Number(paidAmount) || finalTotal) : 0,
                paidCard: (isPaidNow && paymentMethod === 'card') ? finalTotal : 0,
                changeGiven: (isPaidNow && paymentMethod === 'cash' && Number(paidAmount) > finalTotal) ?
                    Number((paidAmount - finalTotal).toFixed(2)) : 0
            },
            customer: customer || { name: 'عميل نقدي' },
            cashierName: cashierName || activeShift.cashierName,
            settledAt: isPaidNow ? invoiceDate : null
        });

        // 4. تحديث حالة الطاولة وحجزها للطلب إذا كان الطلب صالة
        if (orderType === 'dine_in' && resolvedTableId) {
            await RestaurantTable.findByIdAndUpdate(resolvedTableId, {
                status: isPaidNow ? 'available' : 'occupied',
                activeOrderId: isPaidNow ? null : order._id,
                openedAt: isPaidNow ? null : invoiceDate
            });
        }

        // 5. ترحيل النقدية للوردية فقط إذا تم السداد الفعلي
        if (isPaidNow) {
            if (paymentMethod === 'cash') {
                activeShift.cashSales = Number(((activeShift.cashSales || 0) + finalTotal).toFixed(2));
                activeShift.expectedCash = Number(((activeShift.expectedCash || 0) + finalTotal).toFixed(2));
            } else if (paymentMethod === 'card') {
                activeShift.cardSales = Number(((activeShift.cardSales || 0) + finalTotal).toFixed(2));
            }
            await activeShift.save();
        }

        const orderData = order.toObject();

        // تشفير الـ ZATCA QR فقط عند إتمام الفاتورة
        if (isPaidNow) {
            orderData.zatcaQr = generateZatcaTlvBase64({
                sellerName: tenant.name || 'مؤسسة صَرْح',
                vatNumber: tenant.vatNumber || '300000000000003',
                invoiceTimestamp: invoiceDate,
                totalAmount: finalTotal,
                taxAmount: totalTax
            });
        }

        orderData.tenantInfo = {
            name: tenant.name,
            vatNumber: tenant.vatNumber,
            commercialRegister: tenant.commercialRegister,
            phone: tenant.phone,
            address: tenant.address,
            receiptFooter: tenant.receiptFooter,
            currency: tenant.currency || 'ج.م'
        };

        res.status(201).json({
            status: 'success',
            message: isPaidNow ? 'تم إصدار الفاتورة والمحاسبة بنجاح' : 'تم تعليق الطلب وإرساله للمطبخ',
            data: orderData
        });

    } catch (error) {
        res.status(500).json({ error: 'فشل معالجة الطلب', details: error.message });
    }
};

// =========================================================================
// 2. محاسبة وإغلاق طلب معلق مسبقاً (تحصيل حساب طاولة صالة أو دليفري)
// =========================================================================
export const settlePendingOrder = async(req, res) => {
    try {
        const tenant = req.tenant;
        const tenantId = tenant._id;
        const { orderId, paymentMethod = 'cash', paidAmount } = req.body;

        const order = await Order.findOne({
            _id: orderId,
            tenantId,
            orderStatus: { $in: ['open', 'kitchen_preparing', 'ready'] }
        });
        if (!order) {
            return res.status(404).json({ error: 'الطلب غير موجود أو تمت محاسبته مسبقاً' });
        }

        const activeShift = await Shift.findOne({ tenantId, status: 'open' });
        if (!activeShift) {
            return res.status(400).json({ error: 'يجب فتح وردية كاشير أولاً لتحصيل الحساب' });
        }

        const finalTotal = order.financials.totalAmount;
        const paid = Number(paidAmount) || finalTotal;

        order.orderStatus = 'completed';
        order.financials.paymentMethod = paymentMethod;
        order.financials.paidCash = paymentMethod === 'cash' ? paid : 0;
        order.financials.paidCard = paymentMethod === 'card' ? finalTotal : 0;
        order.financials.changeGiven = (paymentMethod === 'cash' && paid > finalTotal) ?
            Number((paid - finalTotal).toFixed(2)) :
            0;
        order.settledAt = new Date();
        await order.save();

        // تحرير الطاولة إن وُجدت
        if (order.tableId) {
            await RestaurantTable.findByIdAndUpdate(order.tableId, {
                status: 'available',
                activeOrderId: null,
                openedAt: null
            });
        }

        // ترحيل النقدية لشيفت الكاشير المفتوح
        if (paymentMethod === 'cash') {
            activeShift.cashSales = Number(((activeShift.cashSales || 0) + finalTotal).toFixed(2));
            activeShift.expectedCash = Number(((activeShift.expectedCash || 0) + finalTotal).toFixed(2));
        } else if (paymentMethod === 'card') {
            activeShift.cardSales = Number(((activeShift.cardSales || 0) + finalTotal).toFixed(2));
        }
        await activeShift.save();

        // توليد الـ QR للفاتورة بعد السداد
        const orderData = order.toObject();
        orderData.zatcaQr = generateZatcaTlvBase64({
            sellerName: tenant.name || 'مؤسسة صَرْح',
            vatNumber: tenant.vatNumber || '300000000000003',
            invoiceTimestamp: order.settledAt,
            totalAmount: finalTotal,
            taxAmount: order.financials.taxAmount
        });

        orderData.tenantInfo = {
            name: tenant.name,
            vatNumber: tenant.vatNumber,
            commercialRegister: tenant.commercialRegister,
            phone: tenant.phone,
            address: tenant.address,
            receiptFooter: tenant.receiptFooter,
            currency: tenant.currency || 'ج.م'
        };

        res.status(200).json({
            status: 'success',
            message: 'تم تحصيل الحساب وإغلاق الطلب بنجاح',
            data: orderData
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل محاسبة الطلب', details: error.message });
    }
};

// =========================================================================
// 3. شاشة المطبخ والبار الحية (Kitchen Display System - KDS)
// =========================================================================

// جلب الطلبات النشطة الموجهة للمطبخ والبار
export const getKitchenOrders = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const orders = await Order.find({
            tenantId,
            orderStatus: { $in: ['open', 'kitchen_preparing', 'ready'] }
        }).sort({ createdAt: 1 }); // ترتيب تصاعدي FIFO لخدمة الأقدم أولاً

        res.status(200).json({ status: 'success', count: orders.length, data: orders });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب طلبات المطبخ', details: error.message });
    }
};

// تحديث حالة تجهيز الطلب في المطبخ
export const updateKitchenOrderStatus = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { orderId } = req.params;
        const { status } = req.body;

        const validStatuses = ['open', 'kitchen_preparing', 'ready', 'completed'];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ error: 'حالة الطلب غير صالحة' });
        }

        const order = await Order.findOneAndUpdate({ _id: orderId, tenantId }, { $set: { orderStatus: status } }, { new: true });

        if (!order) return res.status(404).json({ error: 'الطلب غير موجود' });

        res.status(200).json({ status: 'success', data: order });
    } catch (error) {
        res.status(500).json({ error: 'فشل تحديث حالة الطلب في المطبخ', details: error.message });
    }
};

// =========================================================================
// 4. إدارة الطاولات الحية وديناميكية الصالات (Restaurant Tables)
// =========================================================================

// جلب الطاولات وتوليد البذور الافتراضية لأول مرة
export const getRestaurantTables = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        let tables = await RestaurantTable.find({ tenantId }).sort({ section: 1, tableNumber: 1 });

        if (tables.length === 0) {
            const seedTables = [
                { tableNumber: 'طاولة 1', section: 'الصالة الداخلية', capacity: 4 },
                { tableNumber: 'طاولة 2', section: 'الصالة الداخلية', capacity: 4 },
                { tableNumber: 'طاولة 3', section: 'الصالة الداخلية', capacity: 2 },
                { tableNumber: 'طاولة 4 VIP', section: 'قسم VIP', capacity: 6 },
                { tableNumber: 'تراس 1', section: 'التراس الخارجي', capacity: 4 },
                { tableNumber: 'تراس 2', section: 'التراس الخارجي', capacity: 4 }
            ];
            tables = await RestaurantTable.insertMany(
                seedTables.map(t => ({...t, tenantId, status: 'available' }))
            );
        }

        res.status(200).json({ status: 'success', count: tables.length, data: tables });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب الطاولات', details: error.message });
    }
};

// إضافة أو تعديل طاولة
export const saveRestaurantTable = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { id, tableNumber, section, capacity } = req.body;

        if (!tableNumber || !tableNumber.trim()) {
            return res.status(400).json({ error: 'رقم أو اسم الطاولة مطلوب' });
        }

        if (id) {
            const updated = await RestaurantTable.findOneAndUpdate({ _id: id, tenantId }, {
                tableNumber: tableNumber.trim(),
                section: section || 'الصالة الداخلية',
                capacity: Number(capacity) || 4
            }, { new: true });
            return res.status(200).json({ status: 'success', message: 'تم تحديث الطاولة', data: updated });
        }

        const existing = await RestaurantTable.findOne({ tenantId, tableNumber: tableNumber.trim() });
        if (existing) {
            return res.status(400).json({ error: 'رقم أو اسم الطاولة موجود بالفعل' });
        }

        const created = await RestaurantTable.create({
            tenantId,
            tableNumber: tableNumber.trim(),
            section: section || 'الصالة الداخلية',
            capacity: Number(capacity) || 4,
            status: 'available'
        });

        res.status(201).json({ status: 'success', message: 'تم إضافة الطاولة بنجاح', data: created });
    } catch (error) {
        res.status(500).json({ error: 'فشل حفظ بيانات الطاولة', details: error.message });
    }
};

// حذف طاولة مع التحقق من عدم وجود طلب نشط عليها
export const deleteRestaurantTable = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { id } = req.params;

        const table = await RestaurantTable.findOne({ _id: id, tenantId });
        if (!table) {
            return res.status(404).json({ error: 'الطاولة غير موجودة' });
        }

        if (table.status === 'occupied' || table.activeOrderId) {
            return res.status(400).json({ error: 'لا يمكن حذف طاولة مشغولة بطلب نشط' });
        }

        await RestaurantTable.deleteOne({ _id: id, tenantId });
        res.status(200).json({ status: 'success', message: 'تم حذف الطاولة بنجاح' });
    } catch (error) {
        res.status(500).json({ error: 'فشل حذف الطاولة', details: error.message });
    }
};

// =========================================================================
// 5. جلب الفواتير والتحليلات المالية والتقارير (بدون Optional Chaining)
// =========================================================================

// جلب فواتير وتقارير المبيعات مع فلاتر التاريخ والشيفت
export const getSalesOrders = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { shiftId, startDate, endDate } = req.query;

        const filter = { tenantId: tenantId };
        if (shiftId) filter.shiftId = shiftId;
        if (startDate && endDate) {
            filter.createdAt = { $gte: new Date(startDate), $lte: new Date(endDate) };
        }

        const orders = await Order.find(filter).sort({ createdAt: -1 });

        res.status(200).json({ status: 'success', count: orders.length, data: orders });
    } catch (error) {
        res.status(500).json({ error: 'فشل في جلب الفواتير', details: error.message });
    }
};

// جلب ملخص تقارير المبيعات والأرباح التقديرية بطريقة صريحة
export const getPosAnalytics = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { startDate, endDate } = req.query;

        const filter = { tenantId: tenantId };
        if (startDate && endDate) {
            filter.createdAt = {
                $gte: new Date(new Date(startDate).setHours(0, 0, 0, 0)),
                $lte: new Date(new Date(endDate).setHours(23, 59, 59, 999))
            };
        }

        const orders = await Order.find(filter).sort({ createdAt: -1 });

        let totalSales = 0;
        let totalTax = 0;
        let totalCost = 0;
        let cashSales = 0;
        let cardSales = 0;
        const productStats = {};

        for (let i = 0; i < orders.length; i++) {
            const order = orders[i];
            if (!order || !order.financials) {
                continue;
            }

            const amount = Number(order.financials.totalAmount) || 0;
            const tax = Number(order.financials.taxAmount) || 0;
            const paymentMethod = order.financials.paymentMethod || 'cash';

            totalSales += amount;
            totalTax += tax;

            if (paymentMethod === 'cash') {
                cashSales += amount;
            } else if (paymentMethod === 'card') {
                cardSales += amount;
            }

            if (order.items && Array.isArray(order.items)) {
                for (let j = 0; j < order.items.length; j++) {
                    const item = order.items[j];
                    if (!item) {
                        continue;
                    }

                    const costPrice = Number(item.costPrice) || 0;
                    const quantity = Number(item.quantity) || 0;
                    const totalPrice = Number(item.totalPrice) || 0;

                    totalCost += (costPrice * quantity);

                    const productId = String(item.productId);
                    if (!productStats[productId]) {
                        productStats[productId] = {
                            name: item.name || 'صنف',
                            quantitySold: 0,
                            revenue: 0
                        };
                    }

                    productStats[productId].quantitySold += quantity;
                    productStats[productId].revenue += totalPrice;
                }
            }
        }

        const netProfit = (totalSales - totalTax) - totalCost;
        const topProducts = Object.values(productStats)
            .sort((a, b) => b.quantitySold - a.quantitySold)
            .slice(0, 5);

        const averageOrderValue = orders.length > 0 ?
            Number((totalSales / orders.length).toFixed(2)) :
            0;

        res.status(200).json({
            status: 'success',
            data: {
                totalOrders: orders.length,
                totalSales: Number(totalSales.toFixed(2)),
                totalTax: Number(totalTax.toFixed(2)),
                netProfit: Number(netProfit.toFixed(2)),
                cashSales: Number(cashSales.toFixed(2)),
                cardSales: Number(cardSales.toFixed(2)),
                averageOrderValue: averageOrderValue,
                topProducts: topProducts,
                orders: orders
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل في استخراج التقارير', details: error.message });
    }
};

// =========================================================================
// 6. المرتجعات وإصدار الإشعار الدائن الضريبي (Credit Note)
// =========================================================================

// فحص الفاتورة قبل الإرجاع
export const getInvoiceForReturn = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { invoiceNumber } = req.params;

        const order = await Order.findOne({ tenantId, invoiceNumber });
        if (!order) {
            return res.status(404).json({ error: 'لم يتم العثور على الفاتورة المطلوبة' });
        }

        if (order.orderStatus === 'fully_returned') {
            return res.status(400).json({ error: 'تم إرجاع جميع أصناف هذه الفاتورة بالكامل مسبقاً' });
        }

        const itemsWithRemaining = order.items.map(item => {
            const returned = Number(item.returnedQuantity) || 0;
            const remaining = Math.max(0, item.quantity - returned);
            return {
                ...item.toObject(),
                returnedQuantity: returned,
                remainingQuantity: remaining
            };
        });

        const totalRemaining = itemsWithRemaining.reduce((sum, it) => sum + it.remainingQuantity, 0);
        if (totalRemaining <= 0) {
            order.orderStatus = 'fully_returned';
            await order.save();
            return res.status(400).json({ error: 'تم إرجاع جميع أصناف هذه الفاتورة بالكامل مسبقاً' });
        }

        const responseData = order.toObject();
        responseData.items = itemsWithRemaining;

        res.status(200).json({
            status: 'success',
            data: responseData
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل في جلب بيانات الفاتورة', details: error.message });
    }
};

// معالجة وتثبيت المرتجع وإعادة الكميات للمخزن
export const processReturnOrder = async(req, res) => {
    try {
        const tenant = req.tenant;
        const tenantId = tenant._id;
        const { originalInvoiceNumber, returnItems, reason = 'طلب العميل' } = req.body;

        const activeShift = await Shift.findOne({ tenantId, status: 'open' });
        if (!activeShift) {
            return res.status(400).json({ error: 'يجب فتح شيفت كاشير أولاً لتسجيل عملية الإرجاع' });
        }

        const originalOrder = await Order.findOne({ tenantId, invoiceNumber: originalInvoiceNumber });
        if (!originalOrder) {
            return res.status(404).json({ error: 'الفاتورة الأصلية غير موجودة' });
        }

        if (originalOrder.orderStatus === 'fully_returned') {
            return res.status(400).json({ error: 'تم إرجاع هذه الفاتورة بالكامل مسبقاً' });
        }

        if (!returnItems || returnItems.length === 0) {
            return res.status(400).json({ error: 'يرجى تحديد الأصناف المراد إرجاعها' });
        }

        let returnSubtotal = 0;
        let returnTax = 0;
        const processedReturnItems = [];

        for (const retItem of returnItems) {
            const origItem = originalOrder.items.find(
                i => i.productId.toString() === retItem.productId.toString()
            );

            if (!origItem) {
                return res.status(400).json({ error: 'الصنف المحدد غير موجود بالفاتورة الأصلية' });
            }

            const alreadyReturned = Number(origItem.returnedQuantity) || 0;
            const availableToReturn = origItem.quantity - alreadyReturned;

            if (retItem.quantity > availableToReturn) {
                return res.status(400).json({
                    error: `الكمية المتاحة للإرجاع من [${origItem.name}] هي (${availableToReturn}) فقط!`
                });
            }

            const itemTotal = origItem.unitPrice * retItem.quantity;
            const effectiveTaxRate = tenant.taxRate !== undefined ? (tenant.taxRate / 100) : 0.15;
            const itemTax = itemTotal * effectiveTaxRate;

            returnSubtotal += itemTotal;
            returnTax += itemTax;

            origItem.returnedQuantity = alreadyReturned + Number(retItem.quantity);

            processedReturnItems.push({
                productId: origItem.productId,
                name: origItem.name,
                unitPrice: origItem.unitPrice,
                quantity: retItem.quantity,
                totalPrice: itemTotal
            });

            // إعادة الكميات للمخزن
            await Product.findByIdAndUpdate(origItem.productId, {
                $inc: { stockQuantity: retItem.quantity }
            });
        }

        const totalOrigQty = originalOrder.items.reduce((s, it) => s + it.quantity, 0);
        const totalReturnedQty = originalOrder.items.reduce((s, it) => s + (Number(it.returnedQuantity) || 0), 0);

        if (totalReturnedQty >= totalOrigQty) {
            originalOrder.orderStatus = 'fully_returned';
        } else {
            originalOrder.orderStatus = 'partially_returned';
        }

        originalOrder.markModified('items');
        await originalOrder.save();

        const totalRefundAmount = Number((returnSubtotal + returnTax).toFixed(2));
        const creditNoteNumber = `CN-${Date.now().toString().slice(-6)}`;
        const returnDate = new Date();

        const zatcaCreditNoteTlv = generateZatcaTlvBase64({
            sellerName: tenant.name || 'مؤسسة صَرْح التجارية',
            vatNumber: tenant.vatNumber || '300000000000003',
            invoiceTimestamp: returnDate,
            totalAmount: totalRefundAmount,
            taxAmount: returnTax
        });

        // خصم المبلغ من مبيعات الشيفت الحالي
        if (originalOrder.financials.paymentMethod === 'cash') {
            activeShift.cashSales = Math.max(0, Number((activeShift.cashSales - totalRefundAmount).toFixed(2)));
            activeShift.expectedCash = Math.max(0, Number((activeShift.expectedCash - totalRefundAmount).toFixed(2)));
        } else {
            activeShift.cardSales = Math.max(0, Number((activeShift.cardSales - totalRefundAmount).toFixed(2)));
        }
        await activeShift.save();

        const creditNoteData = {
            creditNoteNumber,
            originalInvoiceNumber,
            createdAt: returnDate,
            cashierName: activeShift.cashierName,
            items: processedReturnItems,
            financials: {
                subtotal: returnSubtotal,
                taxAmount: Number(returnTax.toFixed(2)),
                totalRefundAmount,
                refundMethod: originalOrder.financials.paymentMethod
            },
            reason,
            zatcaQr: zatcaCreditNoteTlv,
            tenantInfo: {
                name: tenant.name,
                vatNumber: tenant.vatNumber,
                commercialRegister: tenant.commercialRegister,
                address: tenant.address,
                phone: tenant.phone,
                currency: tenant.currency || 'ج.م'
            }
        };

        res.status(201).json({
            status: 'success',
            message: 'تم تسجيل المرتجع وإصدار الإشعار الدائن بنجاح',
            data: creditNoteData
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل في معالجة المرتجع', details: error.message });
    }
};