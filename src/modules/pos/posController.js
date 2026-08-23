// src/modules/pos/posController.js
import Order from '../../models/Order.js';
import Product from '../../models/Product.js';
import Shift from '../../models/Shift.js';

// إنشاء فاتورة بيع جديدة + خصم المخزن + تحديث الدرج
export const createSaleOrder = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { items, paymentMethod = 'cash', paidAmount = 0, discount = 0, customer, cashierName } = req.body;

        if (!items || items.length === 0) {
            return res.status(400).json({ error: 'سلة المشتريات فارغة' });
        }

        // جلب الشيفت المفتوح لتسجيل الفاتورة عليه
        const activeShift = await Shift.findOne({ tenantId, status: 'open' });
        if (!activeShift) {
            return res.status(400).json({ error: 'لا يمكن إتمام البيع، يجب فتح شيفت كاشير أولاً' });
        }

        let subtotal = 0;
        let totalTax = 0;
        const orderItems = [];

        // التحقق من المخزون وتجهيز بنود الفاتورة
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

            // خصم المخزون فورياً
            product.stockQuantity -= item.quantity;
            await product.save();
        }

        const netSubtotal = subtotal - (Number(discount) || 0);
        const finalTotal = Number((netSubtotal + totalTax).toFixed(2));
        const paid = Number(paidAmount) || finalTotal;
        const change = paid > finalTotal ? Number((paid - finalTotal).toFixed(2)) : 0;

        const invoiceNumber = `POS-${Date.now().toString().slice(-6)}`;

        const order = await Order.create({
            tenantId,
            shiftId: activeShift._id,
            invoiceNumber,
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

        // تحديث إجماليات الشيفت والدرج
        if (paymentMethod === 'cash') {
            activeShift.cashSales += finalTotal;
            activeShift.expectedCash += finalTotal;
        } else if (paymentMethod === 'card') {
            activeShift.cardSales += finalTotal;
        }
        await activeShift.save();

        res.status(201).json({
            status: 'success',
            message: 'تم إتمام عملية البيع وإصدار الفاتورة وتحديث المخزون بنجاح',
            data: order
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