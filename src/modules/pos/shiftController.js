// src/modules/pos/shiftController.js
import Shift from '../../models/Shift.js';
import Order from '../../models/Order.js';

// فتح شيفت جديد
export const openShift = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { cashierName, openingCash } = req.body;

        const existingOpenShift = await Shift.findOne({ tenantId, status: 'open' });
        if (existingOpenShift) {
            return res.status(400).json({
                error: 'يوجد شيفت مفتوح حالياً بالفعل، يرجى إغلاقه أولاً قبل فتح شيفت جديد',
                shift: existingOpenShift
            });
        }

        const count = await Shift.countDocuments({ tenantId });
        const shiftNumber = `SHF-${(count + 1).toString().padStart(4, '0')}`;
        const defaultCashier = (req.user && req.user.name) ? req.user.name : 'كاشير عام';

        const shift = await Shift.create({
            tenantId,
            shiftNumber,
            cashierName: cashierName || defaultCashier,
            openingCash: Number(openingCash) || 0,
            expectedCash: Number(openingCash) || 0,
            cashSales: 0,
            cardSales: 0,
            expenses: [],
            status: 'open',
            openedAt: new Date()
        });

        res.status(201).json({
            status: 'success',
            message: 'تم فتح الشيفت بنجاح',
            data: shift
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل في فتح الشيفت', details: error.message });
    }
};

// جلب بيانات الشيفت المفتوح حالياً
export const getCurrentShift = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const shift = await Shift.findOne({ tenantId, status: 'open' });

        res.status(200).json({
            status: 'success',
            data: shift || null
        });
    } catch (error) {
        console.log(error)
        res.status(500).json({ error: 'فشل في جلب بيانات الشيفت', details: error.message });
    }
};

// تسجيل مصروف نثري وخصمه من الدرج
export const addExpense = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { amount, reason } = req.body;

        if (!amount || amount <= 0) {
            return res.status(400).json({ error: 'يرجى تحديد مبلغ مصروف صالح أكبر من صفر' });
        }

        if (!reason || reason.trim() === '') {
            return res.status(400).json({ error: 'يرجى كتابة سبب أو بيان المصروف' });
        }

        const activeShift = await Shift.findOne({ tenantId, status: 'open' });
        if (!activeShift) {
            return res.status(400).json({ error: 'لا يوجد شيفت مفتوح حالياً لتسجيل مصروف عليه' });
        }

        const expenseAmount = Number(amount);

        activeShift.expenses.push({
            amount: expenseAmount,
            reason: reason.trim(),
            createdAt: new Date()
        });

        activeShift.expectedCash = Math.max(0, activeShift.expectedCash - expenseAmount);
        await activeShift.save();

        res.status(200).json({
            status: 'success',
            message: 'تم تسجيل المصروف وخصمه من عهدة الدرج بنجاح',
            data: activeShift
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل في تسجيل المصروف', details: error.message });
    }
};

// إغلاق الشيفت وتوليد بيانات تقرير Z-Report الشامل
export const closeShift = async(req, res) => {
    try {
        const tenant = req.tenant;
        const tenantId = tenant._id;
        const { shiftId, actualCash, notes } = req.body;

        const shift = await Shift.findOne({ _id: shiftId, tenantId, status: 'open' });
        if (!shift) {
            return res.status(404).json({ error: 'الشيفت غير موجود أو تم إغلاقه مسبقاً' });
        }

        const actual = Number(actualCash) || 0;
        const difference = actual - shift.expectedCash;

        shift.actualCash = actual;
        shift.difference = Number(difference.toFixed(2));
        shift.notes = notes || '';
        shift.status = 'closed';
        shift.closedAt = new Date();
        await shift.save();

        const shiftOrders = await Order.find({ shiftId: shift._id, tenantId });
        const totalOrdersCount = shiftOrders.length;
        const totalTaxCollected = shiftOrders.reduce((sum, o) => {
            const tax = (o.financials && o.financials.taxAmount) ? o.financials.taxAmount : 0;
            return sum + tax;
        }, 0);
        const totalSalesAmount = shift.cashSales + shift.cardSales;
        const totalExpensesAmount = shift.expenses.reduce((sum, e) => sum + e.amount, 0);

        const zReportData = {
            tenantInfo: {
                name: tenant.name || 'مؤسسة صَرْح التجارية',
                vatNumber: tenant.vatNumber || '300000000000003',
                address: tenant.address || '',
                phone: tenant.phone || ''
            },
            shiftDetails: {
                shiftNumber: shift.shiftNumber,
                cashierName: shift.cashierName,
                openedAt: shift.openedAt,
                closedAt: shift.closedAt,
                totalOrdersCount
            },
            financialSummary: {
                openingCash: shift.openingCash,
                cashSales: shift.cashSales,
                cardSales: shift.cardSales,
                totalSales: Number(totalSalesAmount.toFixed(2)),
                totalTax: Number(totalTaxCollected.toFixed(2)),
                totalExpenses: Number(totalExpensesAmount.toFixed(2)),
                expectedCash: shift.expectedCash,
                actualCash: shift.actualCash,
                difference: shift.difference,
                expensesList: shift.expenses,
                notes: shift.notes
            }
        };

        res.status(200).json({
            status: 'success',
            message: 'تم إغلاق الشيفت وتوليد تقرير Z-Report بنجاح',
            data: zReportData
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل في إغلاق الشيفت', details: error.message });
    }
};