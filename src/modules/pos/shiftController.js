// src/modules/pos/shiftController.js
import Shift from '../../models/Shift.js';

// فتح شيفت جديد للكاشير
export const openShift = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { cashierName, openingCash = 0 } = req.body;

        // التأكد من عدم وجود شيفت مفتوح لنفس الكاشير
        const activeShift = await Shift.findOne({ tenantId, status: 'open' });
        if (activeShift) {
            return res.status(400).json({
                error: 'يوجد شيفت مفتوح بالفعل حالياً، يجب إغلاقه قبل فتح شيفت جديد',
                data: activeShift
            });
        }

        const shiftNumber = `SHF-${Date.now().toString().slice(-6)}`;
        const shift = await Shift.create({
            tenantId,
            cashierName: cashierName || 'كاشير رئيسي',
            shiftNumber,
            openingCash: Number(openingCash) || 0,
            expectedCash: Number(openingCash) || 0,
            status: 'open'
        });

        res.status(201).json({ status: 'success', message: 'تم فتح الشيفت وبدء اليومية بنجاح', data: shift });
    } catch (error) {
        res.status(500).json({ error: 'فشل في فتح الشيفت', details: error.message });
    }
};

// جلب الشيفت الحالي المفتوح
export const getCurrentShift = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const currentShift = await Shift.findOne({ tenantId, status: 'open' });

        res.status(200).json({ status: 'success', data: currentShift || null });
    } catch (error) {
        res.status(500).json({ error: 'فشل في جلب بيانات الشيفت الحالي', details: error.message });
    }
};

// تسجيل مصروف نثري من الدرج أثناء الشيفت
export const addExpense = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { shiftId, amount, reason } = req.body;

        const shift = await Shift.findOne({ _id: shiftId, tenantId, status: 'open' });
        if (!shift) {
            return res.status(404).json({ error: 'الشيفت غير موجود أو تم إغلاقه مسبقاً' });
        }

        shift.expenses.push({ amount: Number(amount), reason: reason || 'مصروف نثري' });
        shift.expectedCash -= Number(amount);
        await shift.save();

        res.status(200).json({ status: 'success', message: 'تم تسجيل المصروف وخصمه من الدرج', data: shift });
    } catch (error) {
        res.status(500).json({ error: 'فشل في تسجيل المصروف', details: error.message });
    }
};

// تقفيل الشيفت ومطابقة النقدية الفردية
export const closeShift = async(req, res) => {
    try {
        const tenantId = req.tenant._id;
        const { shiftId, actualCash, notes } = req.body;

        const shift = await Shift.findOne({ _id: shiftId, tenantId, status: 'open' });
        if (!shift) {
            return res.status(404).json({ error: 'الشيفت غير موجود أو مغلق بالفعل' });
        }

        const actual = Number(actualCash) || 0;
        const difference = actual - shift.expectedCash;

        shift.actualCash = actual;
        shift.difference = difference;
        shift.status = 'closed';
        shift.closedAt = new Date();
        shift.notes = notes;
        await shift.save();

        res.status(200).json({
            status: 'success',
            message: 'تم إغلاق الشيفت وترحيل الحسابات بنجاح',
            data: {
                shiftNumber: shift.shiftNumber,
                openingCash: shift.openingCash,
                cashSales: shift.cashSales,
                cardSales: shift.cardSales,
                totalSales: shift.cashSales + shift.cardSales,
                expectedCash: shift.expectedCash,
                actualCash: shift.actualCash,
                difference: shift.difference // 0 = مطابق، موجب = زيادة، سالب = عجز
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل في تقفيل الشيفت', details: error.message });
    }
};