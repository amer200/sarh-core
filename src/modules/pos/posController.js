// src/modules/pos/posController.js
import Order from '../../models/Order.js';
import Product from '../../models/Product.js';
import Shift from '../../models/Shift.js';
import { generateZatcaTlvBase64 } from '../../utils/zatcaTlv.js';
// إنشاء فاتورة بيع جديدة + خصم المخزن + تحديث الدرج
// إنشاء فاتورة بيع جديدة + خصم المخزن + تشفير الفاتورة الضريبية ZATCA
export const createSaleOrder = async(req, res) => {
    try {
        const tenant = req.tenant;
        const tenantId = tenant._id;
        const { items, paymentMethod = 'cash', paidAmount = 0, discount = 0, customer, cashierName } = req.body;

        if (!items || items.length === 0) {
            return res.status(400).json({ error: 'سلة المشتريات فارغة' });
        }

        const activeShift = await Shift.findOne({ tenantId, status: 'open' });
        if (!activeShift) {
            return res.status(400).json({ error: 'لا يمكن إتمام البيع، يجب فتح شيفت كاشير أولاً' });
        }

        let subtotal = 0;
        let totalTax = 0;
        const orderItems = [];

        for (const item of items) {
            const product = await Product.findOne({ _id: item.productId, tenantId });
            if (!product) {
                return res.status(404).json({ error: `المنتج (${item.name || item.productId}) غير موجود` });
            }

            if (product.stockQuantity < item.quantity) {
                return res.status(400).json({
                    error: `الكمية المتوفرة من [${product.name}] هي (${product.stockQuantity}) فقط!`
                });
            }

            const itemTotal = product.sellingPrice * item.quantity;
            const itemTax = itemTotal * (product.taxRate || 0.15);

            subtotal += itemTotal;
            totalTax += itemTax;

            orderItems.push({
                productId: product._id,
                name: product.name,
                unitPrice: product.sellingPrice,
                costPrice: product.costPrice,
                quantity: item.quantity,
                totalPrice: itemTotal
            });

            product.stockQuantity -= item.quantity;
            await product.save();
        }

        const netSubtotal = subtotal - (Number(discount) || 0);
        const finalTotal = Number((netSubtotal + totalTax).toFixed(2));
        const paid = Number(paidAmount) || finalTotal;
        const change = paid > finalTotal ? Number((paid - finalTotal).toFixed(2)) : 0;
        const invoiceNumber = `POS-${Date.now().toString().slice(-6)}`;
        const invoiceDate = new Date();

        // ✅ تشفير ZATCA TLV Base64 الحقيقي
        const zatcaTlvString = generateZatcaTlvBase64({
            sellerName: tenant.name || 'مؤسسة صَرْح التجارية',
            vatNumber: tenant.vatNumber || '300000000000003', // الرقم الضريبي للمنشأة
            invoiceTimestamp: invoiceDate,
            totalAmount: finalTotal,
            taxAmount: totalTax
        });

        const order = await Order.create({
            tenantId,
            shiftId: activeShift._id,
            invoiceNumber,
            createdAt: invoiceDate,
            items: orderItems,
            financials: {
                subtotal: netSubtotal,
                taxAmount: Number(totalTax.toFixed(2)),
                discount: Number(discount) || 0,
                totalAmount: finalTotal,
                paymentMethod,
                paidCash: paymentMethod === 'cash' ? paid : 0,
                paidCard: paymentMethod === 'card' ? finalTotal : 0,
                changeGiven: change
            },
            customer: customer || { name: 'عميل نقدي' },
            cashierName: cashierName || activeShift.cashierName
        });

        if (paymentMethod === 'cash') {
            activeShift.cashSales += finalTotal;
            activeShift.expectedCash += finalTotal;
        } else if (paymentMethod === 'card') {
            activeShift.cardSales += finalTotal;
        }
        await activeShift.save();

        // إرجاع الفاتورة مع كود الـ QR المشفر
        const orderData = order.toObject();
        orderData.zatcaQr = zatcaTlvString;
        orderData.tenantInfo = {
            name: tenant.name,
            vatNumber: tenant.vatNumber,
            commercialRegister: tenant.commercialRegister,
            phone: tenant.phone,
            address: tenant.address,
            receiptFooter: tenant.receiptFooter
        };
        res.status(201).json({
            status: 'success',
            message: 'تم إصدار الفاتورة وتوليد الرمز الضريبي ZATCA بنجاح',
            data: orderData
        });

    } catch (error) {
        res.status(500).json({ error: 'فشل في إتمام عملية البيع', details: error.message });
    }
};
// جلب فواتير وتقارير المبيعات
export const getSalesOrders = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { shiftId, startDate, endDate } = req.query;

        const filter = { tenantId };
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
// جلب ملخص تقارير المبيعات والأرباح
export const getPosAnalytics = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { startDate, endDate } = req.query;

        const filter = { tenantId };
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

        orders.forEach(order => {
            totalSales += order.financials.totalAmount || 0;
            totalTax += order.financials.taxAmount || 0;

            if (order.financials.paymentMethod === 'cash') {
                cashSales += order.financials.totalAmount || 0;
            } else {
                cardSales += order.financials.totalAmount || 0;
            }

            order.items.forEach(item => {
                const itemCost = (item.costPrice || 0) * item.quantity;
                totalCost += itemCost;

                if (!productStats[item.productId]) {
                    productStats[item.productId] = {
                        name: item.name,
                        quantitySold: 0,
                        revenue: 0
                    };
                }
                productStats[item.productId].quantitySold += item.quantity;
                productStats[item.productId].revenue += item.totalPrice;
            });
        });

        const netProfit = (totalSales - totalTax) - totalCost;
        const topProducts = Object.values(productStats)
            .sort((a, b) => b.quantitySold - a.quantitySold)
            .slice(0, 5);

        res.status(200).json({
            status: 'success',
            data: {
                totalOrders: orders.length,
                totalSales: Number(totalSales.toFixed(2)),
                totalTax: Number(totalTax.toFixed(2)),
                netProfit: Number(netProfit.toFixed(2)),
                cashSales: Number(cashSales.toFixed(2)),
                cardSales: Number(cardSales.toFixed(2)),
                averageOrderValue: orders.length > 0 ? Number((totalSales / orders.length).toFixed(2)) : 0,
                topProducts,
                orders
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل في استخراج التقارير', details: error.message });
    }
};
// src/modules/pos/posController.js

// 1. فحص الفاتورة قبل الإرجاع
export const getInvoiceForReturn = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { invoiceNumber } = req.params;

        const order = await Order.findOne({ tenantId, invoiceNumber });
        if (!order) {
            return res.status(404).json({ error: 'لم يتم العثور على الفاتورة المطلوبة' });
        }

        if (order.status === 'fully_returned') {
            return res.status(400).json({ error: 'تم إرجاع جميع أصناف هذه الفاتورة بالكامل مسبقاً' });
        }

        // حساب الكميات المتبقية لكل صنف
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
            order.status = 'fully_returned';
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

// 2. معالجة وتثبيت المرتجع في قاعدة البيانات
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

        if (originalOrder.status === 'fully_returned') {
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
            const itemTax = itemTotal * 0.15;

            returnSubtotal += itemTotal;
            returnTax += itemTax;

            // ✅ زيادة العداد وتثبيته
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

        // فحص ما إذا كانت الفاتورة أصبحت مرتجعة بالكامل
        const totalOrigQty = originalOrder.items.reduce((s, it) => s + it.quantity, 0);
        const totalReturnedQty = originalOrder.items.reduce((s, it) => s + (Number(it.returnedQuantity) || 0), 0);

        if (totalReturnedQty >= totalOrigQty) {
            originalOrder.status = 'fully_returned';
        } else {
            originalOrder.status = 'partially_returned';
        }

        originalOrder.markModified('items');
        await originalOrder.save(); // ✅ سيتم الحفظ الآن لوجود الحقل في Schema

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

        // خصم من مبيعات الشيفت الحالي
        if (originalOrder.financials.paymentMethod === 'cash') {
            activeShift.cashSales = Math.max(0, activeShift.cashSales - totalRefundAmount);
            activeShift.expectedCash = Math.max(0, activeShift.expectedCash - totalRefundAmount);
        } else {
            activeShift.cardSales = Math.max(0, activeShift.cardSales - totalRefundAmount);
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
                address: tenant.address,
                phone: tenant.phone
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