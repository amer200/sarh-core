// src/modules/lounge/loungeController.js
import crypto from 'crypto';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import LoungeRoom from './models/LoungeRoom.js';
import LoungeSession from './models/LoungeSession.js';
import LoungeShift from './models/LoungeShift.js';
import LoungeProduct from './models/LoungeProduct.js';
import LoungeRefund from './models/LoungeRefund.js';
import LoungeDirectOrder from './models/LoungeDirectOrder.js';
import Tenant from '../../models/Tenant.js';
import User from '../../models/User.js';
import { normalizePhone, isValidPhone, buildPhoneLookupVariants } from '../../utils/phone.js';

const getTenantId = (req) => req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);

const isValidObjectId = (val) => typeof val === 'string' && mongoose.Types.ObjectId.isValid(val) && String(new mongoose.Types.ObjectId(val)) === val;

const signLoungeManagerToken = (tenantId, userId) => {
    return jwt.sign(
        { type: 'LOUNGE_MANAGER', tenantId: String(tenantId), userId: String(userId) },
        process.env.JWT_SECRET,
        { expiresIn: '30m' }
    );
};

const isBcryptHash = (val) => typeof val === 'string' && /^\$2[aby]\$\d{2}\$/.test(val);

export const round2 = (n) => Number((Number(n) || 0).toFixed(2));

// تحديث ذري لأرصدة الوردية لمنع فقدان أي مبيعات عند الطلبات المتزامنة
export const incrementShiftTotals = async (shiftId, tenantId, deltas) => {
    if (!shiftId) return null;
    const inc = {};
    if (deltas.timeSales) inc.timeSales = round2(deltas.timeSales);
    if (deltas.ordersSales) inc.ordersSales = round2(deltas.ordersSales);
    if (deltas.directCafeSales) inc.directCafeSales = round2(deltas.directCafeSales);
    if (deltas.totalSales) inc.totalSales = round2(deltas.totalSales);
    if (deltas.totalHoursBilled) inc.totalHoursBilled = Number(deltas.totalHoursBilled.toFixed(2));
    if (deltas.expectedCash) inc.expectedCash = round2(deltas.expectedCash);

    if (Object.keys(inc).length === 0) return null;
    return await LoungeShift.findOneAndUpdate(
        { _id: shiftId, tenantId },
        { $inc: inc },
        { new: true }
    );
};

// خصم ذري للمخزون مع التحقق الصارم من توافر الرصيد (يمنع البيع على المكشوف)
export const deductProductStockAtomic = async (productId, tenantId, qty) => {
    if (!isValidObjectId(String(productId))) return { product: null, deducted: false };

    const product = await LoungeProduct.findOne({ _id: productId, tenantId, isActive: true });
    if (!product) {
        return { error: 'الصنف غير موجود في المنيو' };
    }

    if (!product.isCountable) {
        return { product, deducted: false };
    }

    const updated = await LoungeProduct.findOneAndUpdate(
        { _id: product._id, tenantId, isActive: true, isCountable: true, stock: { $gte: qty } },
        { $inc: { stock: -qty } },
        { new: true }
    );

    if (!updated) {
        return { error: `المخزون غير كافٍ للصنف (${product.name}) — المتاح: ${product.stock}` };
    }

    return { product: updated, deducted: true };
};

// إرجاع ذري للمخزون
export const restoreProductStockAtomic = async (productId, tenantId, qty) => {
    if (!productId || !isValidObjectId(String(productId)) || qty <= 0) return;
    await LoungeProduct.findOneAndUpdate(
        { _id: productId, tenantId, isCountable: true },
        { $inc: { stock: qty } }
    );
};

// ==========================================
// 1. ورديات الصالة المستقلة (Lounge Shifts)
// ==========================================

export const getCurrentLoungeShift = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        if (!tenantId) return res.status(400).json({ error: 'تعذر تحديد هوية المنشأة' });

        const shift = await LoungeShift.findOne({ tenantId, status: 'open' });
        res.status(200).json({ status: 'success', data: shift || null });
    } catch (error) {
        console.error('getCurrentLoungeShift Error:', error);
        res.status(500).json({ error: 'فشل جلب وردية الصالة' });
    }
};

export const openLoungeShift = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        if (!tenantId) return res.status(400).json({ error: 'تعذر تحديد هوية المنشأة' });

        const { cashierName, openingCash = 0 } = req.body || {};
        const numericOpening = Number(openingCash);
        if (!Number.isFinite(numericOpening) || numericOpening < 0 || numericOpening > 1000000) {
            return res.status(400).json({ error: 'الرصيد الافتتاحي بالدرج يجب أن يكون رقماً صحيحاً (0 أو أكبر)' });
        }

        const existingShift = await LoungeShift.findOne({ tenantId, status: 'open' });
        if (existingShift) {
            return res.status(200).json({
                status: 'success',
                message: 'يوجد وردية صالة مفتوحة بالفعل',
                data: existingShift
            });
        }

        const count = await LoungeShift.countDocuments({ tenantId });
        const shiftNumber = `LSH-${String(count + 1).padStart(4, '0')}`;
        const cleanCashier = req.user?.role === 'TENANT_STAFF'
            ? (typeof req.user.name === 'string' && req.user.name.trim() ? req.user.name.trim().slice(0, 80) : 'كاشير الصالة')
            : (typeof cashierName === 'string' && cashierName.trim()
                ? cashierName.trim().slice(0, 80)
                : 'كاشير الصالة');

        const shift = await LoungeShift.create({
            tenantId,
            cashierName: cleanCashier,
            shiftNumber,
            openingCash: round2(numericOpening),
            expectedCash: round2(numericOpening),
            status: 'open'
        });

        res.status(201).json({ status: 'success', data: shift });
    } catch (error) {
        // تعامل سلس مع التزامن عند وجود فهرس فريد للوردية المفتوحة
        if (error && error.code === 11000) {
            const tenantId = getTenantId(req);
            const openShift = await LoungeShift.findOne({ tenantId, status: 'open' });
            if (openShift) {
                return res.status(200).json({
                    status: 'success',
                    message: 'يوجد وردية صالة مفتوحة بالفعل',
                    data: openShift
                });
            }
        }
        console.error('openLoungeShift Error:', error);
        res.status(500).json({ error: 'فشل فتح وردية الصالة' });
    }
};

export const closeLoungeShift = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        if (!tenantId) return res.status(400).json({ error: 'تعذر تحديد هوية المنشأة' });

        const { shiftId, actualCash = 0, notes = '', forceClose = false } = req.body || {};

        const numericActual = Number(actualCash);
        if (!Number.isFinite(numericActual) || numericActual < 0 || numericActual > 10000000) {
            return res.status(400).json({ error: 'مبلغ الكاش الفعلي غير صالح' });
        }

        // السماح بتقفيل الوردية حتى مع وجود غرف شغالة (ترحيل الغرف النشطة تلقائياً للوردية التالية)
        const carriedOverRoomsCount = await LoungeSession.countDocuments({
            tenantId,
            status: 'active'
        });

        const filter = shiftId && isValidObjectId(String(shiftId))
            ? { _id: shiftId, tenantId, status: 'open' }
            : { tenantId, status: 'open' };

        // قراءة مبدئية للوردية ثم إغلاق ذري يمنع الإغلاق المزدوج
        const openShift = await LoungeShift.findOne(filter);
        if (!openShift) {
            return res.status(404).json({ error: 'لا توجد وردية صالة مفتوحة حالياً لإغلاقها' });
        }

        const closedAt = new Date();
        const difference = round2(numericActual - (openShift.expectedCash || 0));

        const shift = await LoungeShift.findOneAndUpdate(
            { _id: openShift._id, tenantId, status: 'open' },
            {
                $set: {
                    actualCash: round2(numericActual),
                    difference,
                    notes: typeof notes === 'string' ? notes.trim().slice(0, 500) : '',
                    status: 'closed',
                    closedAt
                }
            },
            { new: true }
        );

        if (!shift) {
            return res.status(409).json({ error: 'تم تقفيل هذه الوردية بالفعل' });
        }

        const pendingRefundsCount = await LoungeRefund.countDocuments({
            tenantId,
            shiftId: shift._id,
            status: 'pending'
        });

        const tenantDoc = await Tenant.findById(tenantId).select('phone name').lean().catch(() => null);
        const ownerPhone = tenantDoc?.phone ? String(tenantDoc.phone).replace(/\D/g, '') : '';

        res.status(200).json({
            status: 'success',
            message: 'تم تقفيل وردية الصالة بنجاح',
            data: {
                ownerPhone,
                shiftDetails: {
                    shiftNumber: shift.shiftNumber,
                    cashierName: shift.cashierName,
                    openedAt: shift.openedAt,
                    closedAt: shift.closedAt,
                    pendingRefundsCount,
                    carriedOverRoomsCount,
                    ownerPhone,
                    notes: shift.notes || ''
                },
                carriedOverRoomsCount,
                notes: shift.notes || '',
                financialSummary: {
                    openingCash: shift.openingCash || 0,
                    timeSales: shift.timeSales || 0,
                    ordersSales: shift.ordersSales || 0,
                    directCafeSales: shift.directCafeSales || 0,
                    totalSales: shift.totalSales || 0,
                    totalHoursBilled: Number((shift.totalHoursBilled || 0).toFixed(1)),
                    expectedCash: shift.expectedCash || 0,
                    actualCash: shift.actualCash || 0,
                    difference: shift.difference || 0
                }
            }
        });
    } catch (error) {
        console.error('closeLoungeShift Error:', error);
        res.status(500).json({ error: 'فشل تقفيل وردية الصالة' });
    }
};

export const getLoungeShiftsHistory = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const [shifts, tenantDoc] = await Promise.all([
            LoungeShift.find({ tenantId, status: 'closed' }).sort({ closedAt: -1 }).limit(30),
            Tenant.findById(tenantId).select('phone name').lean().catch(() => null)
        ]);
        const ownerPhone = tenantDoc?.phone ? String(tenantDoc.phone).replace(/\D/g, '') : '';
        res.status(200).json({ status: 'success', ownerPhone, data: shifts });
    } catch (error) {
        console.error('getLoungeShiftsHistory Error:', error);
        res.status(500).json({ error: 'فشل جلب سجل الورديات' });
    }
};

// ==========================================
// 2. الغرف والأجهزة وتشغيل الجلسات
// ==========================================

export const getRoomsWithActiveSessions = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        if (!tenantId) return res.status(400).json({ error: 'تعذر تحديد هوية المنشأة' });

        let rooms = await LoungeRoom.find({ tenantId, isActive: true }).sort({ createdAt: 1 });

        // زرع غرف افتراضية فقط لو الصالة جديدة ولم تُنشئ أي غرفة من قبل (ولا تعيد الزرع بعد الحذف)
        if (rooms.length === 0) {
            const totalEverCreated = await LoungeRoom.countDocuments({ tenantId });
            if (totalEverCreated === 0) {
                rooms = await LoungeRoom.insertMany([
                    {
                        tenantId,
                        name: 'غرفة 1 (PS4)',
                        deviceType: 'PS',
                        supportsPS4: true,
                        supportsPS5: false,
                        rates: { ps4Single: 25, ps4Multi: 35, ps5Single: 45, ps5Multi: 60, simPrice: 60 }
                    },
                    {
                        tenantId,
                        name: 'غرفة VIP (PS4 + PS5)',
                        deviceType: 'PS',
                        supportsPS4: true,
                        supportsPS5: true,
                        rates: { ps4Single: 30, ps4Multi: 40, ps5Single: 50, ps5Multi: 70, simPrice: 60 }
                    },
                    {
                        tenantId,
                        name: 'محاكي قيادة F1',
                        deviceType: 'SIM',
                        supportsPS4: false,
                        supportsPS5: false,
                        rates: { ps4Single: 20, ps4Multi: 30, ps5Single: 40, ps5Multi: 50, simPrice: 70 }
                    }
                ]);
            }
        }

        // ضمان وجود وحفظ qrToken فعلي في MongoDB لكل غرفة قديمة أو جديدة
        const missingQrRooms = rooms.filter((r) => !r.qrToken);
        if (missingQrRooms.length > 0) {
            const ops = missingQrRooms.map((r) => {
                const tok = crypto.randomBytes(8).toString('hex');
                r.qrToken = tok;
                return {
                    updateOne: {
                        filter: { _id: r._id },
                        update: { $set: { qrToken: tok } }
                    }
                };
            });
            await LoungeRoom.bulkWrite(ops);
        }

        const activeSessions = await LoungeSession.find({
            tenantId,
            status: { $in: ['active', 'pending_void'] }
        });

        const activeSessionMap = {};
        activeSessions.forEach((session) => {
            const currentInterval = session.intervals.length > 0
                ? session.intervals[session.intervals.length - 1]
                : null;
            const activeCharges = (session.charges || []).filter((c) => c.status !== 'refunded');
            const chargesTotal = round2(activeCharges.reduce((sum, c) => sum + (Number(c.price) * Number(c.qty || 1)), 0));

            activeSessionMap[session.roomId.toString()] = {
                sessionId: session._id,
                sessionPin: session.sessionPin || null,
                startTime: session.startTime,
                consoleType: session.consoleType,
                targetMinutes: session.targetMinutes,
                playMode: currentInterval ? currentInterval.playMode : 'single',
                status: session.status,
                chargesCount: activeCharges.length,
                chargesTotal,
                intervals: (session.intervals || []).map((inv) => ({
                    playMode: inv.playMode,
                    startTime: inv.startTime,
                    endTime: inv.endTime || null,
                    actualMins: inv.actualMins || 0,
                    billedMins: inv.billedMins || 0,
                    cost: inv.cost || 0
                })),
                charges: activeCharges.map((c) => ({
                    _id: c._id,
                    clientChargeId: c.clientChargeId || null,
                    productId: c.productId || null,
                    description: c.description,
                    price: c.price,
                    qty: c.qty || 1,
                    type: c.type || 'order',
                    status: c.status || 'active',
                    createdAt: c.createdAt
                }))
            };
        });

        const result = rooms.map((room) => ({
            ...room.toObject(),
            session: activeSessionMap[room._id.toString()] || null
        }));

        res.status(200).json({ status: 'success', data: result });
    } catch (error) {
        console.error('getRoomsWithActiveSessions Error:', error);
        res.status(500).json({ error: 'فشل جلب الغرف' });
    }
};

export const saveLoungeRoom = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const {
            id,
            name,
            deviceType = 'PS',
            supportsPS4,
            supportsPS5,
            rates = {},
            category,
            icon,
            billingMode = 'ps',
            minBillableMinutes = 0
        } = req.body || {};

        if (typeof name !== 'string' || !name.trim()) {
            return res.status(400).json({ error: 'اسم الجهاز أو الغرفة مطلوب' });
        }

        const cleanType = ['PS', 'SIM'].includes(deviceType) ? deviceType : 'PS';
        let ps4Flag = Boolean(supportsPS4);
        let ps5Flag = Boolean(supportsPS5);
        if (cleanType === 'PS' && !ps4Flag && !ps5Flag) {
            return res.status(400).json({ error: 'يجب تحديد دعم PS4 أو PS5 على الأقل لغرفة البلايستيشن' });
        }
        if (cleanType === 'SIM') {
            ps4Flag = false;
            ps5Flag = false;
        }

        const cleanBillingMode = ['ps', 'hourly', 'orders_only'].includes(billingMode) ? billingMode : 'ps';
        const parsedMinMins = Math.round(Number(minBillableMinutes) || 0);
        const cleanMinBillableMinutes = cleanBillingMode === 'orders_only'
            ? 0
            : Math.min(180, Math.max(0, parsedMinMins));
        const cleanCategory = typeof category === 'string' && category.trim()
            ? category.trim().slice(0, 40)
            : (cleanBillingMode === 'orders_only' ? 'كافيه' : cleanType === 'SIM' ? 'محاكيات' : 'بلايستيشن');
        const cleanIcon = typeof icon === 'string' && icon.trim()
            ? icon.trim().slice(0, 8)
            : (cleanBillingMode === 'orders_only' ? '☕' : cleanType === 'SIM' ? '🏎️' : '🎮');

        if (cleanBillingMode === 'orders_only' || cleanBillingMode === 'hourly') {
            ps4Flag = true;
            ps5Flag = false;
        }

        const hourlyRate = Math.max(0, Number(rates.ps4Single ?? 40) || 0);
        const cleanRates = cleanBillingMode === 'orders_only'
            ? { ps4Single: 0, ps4Multi: 0, ps5Single: 0, ps5Multi: 0, simPrice: 0 }
            : cleanBillingMode === 'hourly'
                ? { ps4Single: hourlyRate, ps4Multi: hourlyRate, ps5Single: hourlyRate, ps5Multi: hourlyRate, simPrice: hourlyRate }
                : {
                    ps4Single: Math.max(0, Number(rates.ps4Single ?? 25) || 0),
                    ps4Multi: Math.max(0, Number(rates.ps4Multi ?? 35) || 0),
                    ps5Single: Math.max(0, Number(rates.ps5Single ?? 45) || 0),
                    ps5Multi: Math.max(0, Number(rates.ps5Multi ?? 60) || 0),
                    simPrice: Math.max(0, Number(rates.simPrice ?? 60) || 0)
                };

        if (id && isValidObjectId(String(id))) {
            const updated = await LoungeRoom.findOneAndUpdate(
                { _id: id, tenantId },
                {
                    name: name.trim().slice(0, 80),
                    category: cleanCategory,
                    icon: cleanIcon,
                    billingMode: cleanBillingMode,
                    minBillableMinutes: cleanMinBillableMinutes,
                    deviceType: cleanType,
                    supportsPS4: ps4Flag,
                    supportsPS5: ps5Flag,
                    rates: cleanRates
                },
                { new: true }
            );
            if (!updated) return res.status(404).json({ error: 'الغرفة غير موجودة' });
            return res.status(200).json({ status: 'success', data: updated });
        }

        const created = await LoungeRoom.create({
            tenantId,
            name: name.trim().slice(0, 80),
            category: cleanCategory,
            icon: cleanIcon,
            billingMode: cleanBillingMode,
            minBillableMinutes: cleanMinBillableMinutes,
            deviceType: cleanType,
            supportsPS4: ps4Flag,
            supportsPS5: ps5Flag,
            rates: cleanRates
        });

        res.status(201).json({ status: 'success', data: created });
    } catch (error) {
        console.error('saveLoungeRoom Error:', error);
        res.status(500).json({ error: 'فشل حفظ الغرفة' });
    }
};

export const deleteLoungeRoom = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { id } = req.params;

        if (!isValidObjectId(String(id))) {
            return res.status(400).json({ error: 'معرّف الغرفة غير صالح' });
        }

        const activeSession = await LoungeSession.findOne({
            tenantId,
            roomId: id,
            status: { $in: ['active', 'pending_void'] }
        });
        if (activeSession) {
            return res.status(409).json({ error: 'لا يمكن حذف غرفة عليها جلسة نشطة حالياً، يرجى إغلاق الجلسة أولاً' });
        }

        await LoungeRoom.findOneAndUpdate({ _id: id, tenantId }, { isActive: false });
        res.status(200).json({ status: 'success', message: 'تم حذف الجهاز بنجاح' });
    } catch (error) {
        console.error('deleteLoungeRoom Error:', error);
        res.status(500).json({ error: 'فشل حذف الجهاز' });
    }
};

// دالة موحدة دقيقة لحساب تكلفة الوقت والمشاريب بدون تضخيم فترات التحويل وبإجمالي متطابق 100%
export const calculateSessionBilling = (session, room, now = new Date()) => {
    if (!session.intervals || session.intervals.length === 0) {
        session.intervals = [{
            playMode: 'single',
            startTime: session.startTime || now,
            endTime: now
        }];
    } else {
        const lastInterval = session.intervals[session.intervals.length - 1];
        if (lastInterval && !lastInterval.endTime) {
            lastInterval.endTime = now;
        }
    }

    // حساب إجمالي الملي ثانية الفعلية بدون تقريب مبكر لكل فترة على حدة
    let totalMs = 0;
    const intervalMsList = session.intervals.map((inv) => {
        const startMs = inv.startTime ? new Date(inv.startTime).getTime() : now.getTime();
        const endMs = inv.endTime ? new Date(inv.endTime).getTime() : now.getTime();
        const ms = Math.max(1000, endMs - startMs);
        totalMs += ms;
        inv.actualMins = Math.max(1, Math.round(ms / 60000));
        return ms;
    });

    const totalActualMins = Math.max(1, Math.ceil(totalMs / 60000));
    const targetMins = Number(session.targetMinutes) || 0;

    let totalBilledMins = 0;
    const intervalsDetails = [];
    const customMinMins = Math.max(0, Math.min(180, Math.round(Number(room && room.minBillableMinutes) || 0)));

    const resolveRate = (val, fallback) => (val !== undefined && val !== null && Number.isFinite(Number(val)) ? Number(val) : fallback);

    if (room && room.billingMode === 'orders_only') {
        totalBilledMins = 0;
        intervalsDetails.push({
            mode: 'طلبات فقط',
            billedMins: 0,
            cost: 0
        });
    } else if (room && (room.billingMode === 'hourly' || room.deviceType === 'SIM')) {
        if (targetMins > 0 && totalActualMins <= targetMins + 5) {
            totalBilledMins = targetMins;
        } else if (customMinMins > 0) {
            totalBilledMins = totalActualMins <= customMinMins
                ? customMinMins
                : Math.max(customMinMins, Math.ceil((totalActualMins - 5) / 15) * 15);
        } else {
            totalBilledMins = totalActualMins <= 5
                ? 30
                : Math.max(30, Math.ceil((totalActualMins - 5) / 30) * 30);
        }

        const simRate = resolveRate(room.rates && room.rates.simPrice, 60);
        const simCost = Math.round((totalBilledMins / 60) * simRate);

        intervalsDetails.push({
            mode: room.billingMode === 'hourly' ? (room.category || 'ساعة موحدة') : 'محاكي قيادة',
            billedMins: totalBilledMins,
            cost: simCost
        });
    } else {
        // احترام الوقت المحدد المتفق عليه مع العميل (مع 5 دقائق سماحية لإيقاف الجهاز بعد الجرس)
        if (targetMins > 0 && totalActualMins <= targetMins + 5) {
            totalBilledMins = targetMins;
        } else if (customMinMins > 0) {
            totalBilledMins = totalActualMins <= customMinMins
                ? customMinMins
                : Math.max(customMinMins, Math.ceil((totalActualMins - 5) / 15) * 15);
        } else {
            totalBilledMins = 60;
            if (totalActualMins >= 75) {
                totalBilledMins = 60 + Math.floor((totalActualMins - 60 + 15) / 30) * 30;
            }
        }

        let remainingBilledMins = totalBilledMins;
        session.intervals.forEach((inv, index) => {
            const isLast = index === session.intervals.length - 1;
            const ratio = totalMs > 0 ? (intervalMsList[index] / totalMs) : (1 / session.intervals.length);
            const billedForInv = isLast ? Math.max(0, remainingBilledMins) : Math.round(totalBilledMins * ratio);
            remainingBilledMins -= billedForInv;

            let rate = 0;
            if (session.consoleType === 'PS4') {
                rate = inv.playMode === 'multi'
                    ? resolveRate(room && room.rates && room.rates.ps4Multi, 30)
                    : resolveRate(room && room.rates && room.rates.ps4Single, 20);
            } else {
                rate = inv.playMode === 'multi'
                    ? resolveRate(room && room.rates && room.rates.ps5Multi, 50)
                    : resolveRate(room && room.rates && room.rates.ps5Single, 40);
            }

            const cost = Math.round((billedForInv / 60) * (rate || 0));
            inv.billedMins = billedForInv;
            inv.cost = cost;

            intervalsDetails.push({
                mode: inv.playMode === 'multi' ? 'Multi' : 'فردي',
                billedMins: billedForInv,
                cost
            });
        });
    }

    // تطابق 100% بين مجموع سطور الإيصال وإجمالي الوقت
    const roundedTimeCost = intervalsDetails.reduce((sum, item) => sum + (item.cost || 0), 0);
    const activeCharges = (session.charges || []).filter((c) => c.status === 'active');
    const ordersCost = round2(activeCharges.reduce((sum, c) => sum + (Number(c.price) * Number(c.qty || 1)), 0));
    const finalTotal = round2(roundedTimeCost + ordersCost);
    const billedHours = Number((totalBilledMins / 60).toFixed(2));

    return {
        totalActualMins,
        totalBilledMins,
        billedHours,
        timeCost: roundedTimeCost,
        ordersCost,
        finalTotal,
        intervalsDetails,
        activeCharges
    };
};

// بدء جلسة صريح ومستقل (لا يمكن أن يوقف غرفة بالخطأ)
export const startRoomSession = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { roomId, playMode = 'single', consoleType = 'PS4', targetMinutes = 0 } = req.body || {};

        if (!isValidObjectId(String(roomId))) {
            return res.status(400).json({ error: 'معرّف الغرفة غير صالح' });
        }

        const activeShift = await LoungeShift.findOne({ tenantId, status: 'open' });
        if (!activeShift) {
            return res.status(400).json({ error: 'يجب فتح وردية صالة أولاً قبل تشغيل أي غرفة' });
        }

        const room = await LoungeRoom.findOne({ _id: roomId, tenantId, isActive: true });
        if (!room) return res.status(404).json({ error: 'الغرفة غير موجودة' });

        const cleanMode = ['single', 'multi'].includes(playMode) ? playMode : 'single';
        const cleanConsole = room.deviceType === 'SIM'
            ? 'SIM'
            : (['PS4', 'PS5'].includes(consoleType) ? consoleType : 'PS4');
        const cleanTarget = Math.max(0, Math.min(720, Number(targetMinutes) || 0));

        const now = new Date();
        const newSession = await LoungeSession.create({
            tenantId,
            roomId: room._id,
            shiftId: activeShift._id,
            startTime: now,
            status: 'active',
            consoleType: cleanConsole,
            targetMinutes: cleanTarget,
            intervals: [{
                playMode: cleanMode,
                startTime: now,
                endTime: null
            }]
        });

        return res.status(201).json({
            status: 'started',
            session: newSession
        });
    } catch (error) {
        if (error && error.code === 11000) {
            return res.status(409).json({ error: 'الغرفة مشغولة بالفعل بجلسة نشطة!' });
        }
        console.error('startRoomSession Error:', error);
        res.status(500).json({ error: 'فشل بدء الجلسة' });
    }
};

// إيقاف ومحاسبة جلسة صريح ومحصّن ذرياً ضد النقر المزدوج والسباق مع الإلغاء
export const stopRoomSession = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { roomId } = req.body || {};

        if (!isValidObjectId(String(roomId))) {
            return res.status(400).json({ error: 'معرّف الغرفة غير صالح' });
        }

        const room = await LoungeRoom.findOne({ _id: roomId, tenantId });
        if (!room) return res.status(404).json({ error: 'الغرفة غير موجودة' });

        const now = new Date();

        // استلام ذري للجلسة النشطة: مستحيل طلبان متزامنان يقفلوا نفس الجلسة مرتين
        const activeSession = await LoungeSession.findOneAndUpdate(
            { tenantId, roomId, status: 'active' },
            { $set: { status: 'closed', endTime: now } },
            { new: true }
        );

        if (!activeSession) {
            return res.status(409).json({ error: 'لا توجد جلسة نشطة لهذه الغرفة أو تم إغلاقها بالفعل' });
        }

        const billing = calculateSessionBilling(activeSession, room, now);

        activeSession.timeCost = billing.timeCost;
        activeSession.ordersCost = billing.ordersCost;
        activeSession.totalPrice = billing.finalTotal;
        activeSession.markModified('intervals');
        await activeSession.save();

        const activeShift = await LoungeShift.findOne({ tenantId, status: 'open' });
        const targetShiftId = activeShift ? activeShift._id : activeSession.shiftId;
        if (targetShiftId) {
            await incrementShiftTotals(targetShiftId, tenantId, {
                timeSales: billing.timeCost,
                ordersSales: billing.ordersCost,
                totalSales: billing.finalTotal,
                totalHoursBilled: billing.billedHours,
                expectedCash: billing.finalTotal
            });
        }

        return res.status(200).json({
            status: 'stopped',
            bill: {
                roomName: room.name,
                consoleType: activeSession.consoleType,
                actualMinutes: billing.totalActualMins,
                billedMinutes: billing.totalBilledMins,
                timeCost: billing.timeCost,
                ordersCost: billing.ordersCost,
                total: billing.finalTotal,
                intervalsDetails: billing.intervalsDetails,
                chargesDetails: billing.activeCharges
            }
        });
    } catch (error) {
        console.error('stopRoomSession Error:', error);
        res.status(500).json({ error: 'فشل إيقاف الجلسة' });
    }
};

// مسار متوافق مع الإصدارات السابقة يوجه بوضوح إلى Start أو Stop
export const toggleRoomSession = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { roomId, intent } = req.body || {};

        if (intent === 'start') return startRoomSession(req, res);
        if (intent === 'stop') return stopRoomSession(req, res);

        const activeSession = await LoungeSession.findOne({
            tenantId,
            roomId,
            status: { $in: ['active', 'pending_void'] }
        });

        if (activeSession) {
            return stopRoomSession(req, res);
        }
        return startRoomSession(req, res);
    } catch (error) {
        console.error('toggleRoomSession Error:', error);
        res.status(500).json({ error: 'فشل معالجة الجلسة' });
    }
};

export const switchSessionMode = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { roomId, newMode } = req.body || {};

        if (!['single', 'multi'].includes(newMode)) {
            return res.status(400).json({ error: 'نمط اللعب غير صالح (single أو multi فقط)' });
        }

        const session = await LoungeSession.findOne({ tenantId, roomId, status: 'active' });
        if (!session) return res.status(404).json({ error: 'لا توجد جلسة نشطة' });

        if (session.consoleType === 'SIM') {
            return res.status(400).json({ error: 'محاكي القيادة لا يدعم التبديل بين فردي وMulti' });
        }

        const lastInterval = session.intervals[session.intervals.length - 1];
        if (lastInterval && lastInterval.playMode === newMode) {
            return res.status(200).json({ status: 'success', message: `الجلسة تعمل بالفعل بنمط ${newMode}` });
        }

        const now = new Date();
        if (lastInterval && !lastInterval.endTime) {
            lastInterval.endTime = now;
        }

        session.intervals.push({ playMode: newMode, startTime: now, endTime: null });
        await session.save();

        res.status(200).json({ status: 'success', message: `تم التحويل إلى ${newMode === 'multi' ? 'Multi' : 'فردي'}` });
    } catch (error) {
        console.error('switchSessionMode Error:', error);
        res.status(500).json({ error: 'فشل تحويل نمط اللعب' });
    }
};

export const addChargeToSession = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { roomId, description, price, type = 'order', productId = null, qty = 1 } = req.body || {};

        const numericQty = parseInt(qty, 10);
        if (!Number.isFinite(numericQty) || numericQty < 1 || numericQty > 100) {
            return res.status(400).json({ error: 'الكمية يجب أن تكون رقماً صحيحاً بين 1 و 100' });
        }

        const session = await LoungeSession.findOne({ tenantId, roomId, status: 'active' });
        if (!session) return res.status(404).json({ error: 'الغرفة غير مشغولة' });

        let finalDescription = typeof description === 'string' ? description.trim() : '';
        let finalPrice = Number(price);
        let finalType = ['order', 'penalty'].includes(type) ? type : 'order';
        let cleanProductId = null;

        if (productId && isValidObjectId(String(productId))) {
            const stockResult = await deductProductStockAtomic(String(productId), tenantId, numericQty);
            if (stockResult.error) {
                return res.status(400).json({ error: stockResult.error });
            }
            const prod = stockResult.product;
            cleanProductId = prod._id;
            finalDescription = prod.name;
            finalPrice = Number(prod.price);
            finalType = prod.type || 'order';
        } else {
            if (!finalDescription) {
                return res.status(400).json({ error: 'يرجى إدخال وصف الطلب' });
            }
            if (!Number.isFinite(finalPrice) || finalPrice < 0 || finalPrice > 100000) {
                return res.status(400).json({ error: 'سعر الطلب غير صالح' });
            }
        }

        const existing = session.charges.find(
            (c) =>
                c.status === 'active' &&
                c.description === finalDescription &&
                Number(c.price) === finalPrice &&
                c.type === finalType &&
                String(c.productId || '') === String(cleanProductId || '')
        );

        if (existing) {
            existing.qty = (existing.qty || 1) + numericQty;
        } else {
            session.charges.push({
                productId: cleanProductId,
                description: finalDescription.slice(0, 120),
                price: round2(finalPrice),
                qty: numericQty,
                type: finalType,
                status: 'active'
            });
        }

        await session.save();
        res.status(200).json({
            status: 'success',
            data: session.charges.filter((c) => c.status !== 'refunded')
        });
    } catch (error) {
        console.error('addChargeToSession Error:', error);
        res.status(500).json({ error: 'فشل إضافة الطلب' });
    }
};

export const getSessionCharges = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { roomId } = req.params;

        const session = await LoungeSession.findOne({ tenantId, roomId, status: { $in: ['active', 'pending_void'] } });
        if (!session) return res.status(200).json({ status: 'success', data: [] });

        res.status(200).json({ status: 'success', data: session.charges.filter((c) => c.status !== 'refunded') });
    } catch (error) {
        console.error('getSessionCharges Error:', error);
        res.status(500).json({ error: 'فشل جلب الطلبات' });
    }
};

export const removeChargeFromSession = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { roomId, chargeId } = req.params;

        const session = await LoungeSession.findOne({ tenantId, roomId, status: 'active' });
        if (!session) return res.status(404).json({ error: 'الجلسة غير موجودة' });

        const chargeIndex = session.charges.findIndex((c) => String(c._id) === String(chargeId));
        if (chargeIndex === -1) return res.status(404).json({ error: 'الطلب غير مسجل' });

        const charge = session.charges[chargeIndex];
        if (charge.productId) {
            await restoreProductStockAtomic(charge.productId, tenantId, Number(charge.qty || 1));
        }

        session.charges.splice(chargeIndex, 1);
        await session.save();

        res.status(200).json({
            status: 'success',
            data: session.charges.filter((c) => c.status !== 'refunded')
        });
    } catch (error) {
        console.error('removeChargeFromSession Error:', error);
        res.status(500).json({ error: 'فشل حذف الطلب' });
    }
};

// ==========================================
// 3. منيو ومخزن الصالة المستقل (Lounge Menu)
// ==========================================

export const getLoungeProducts = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        let products = await LoungeProduct.find({ tenantId, isActive: true }).sort({ createdAt: -1 });

        if (products.length === 0) {
            const totalEverCreated = await LoungeProduct.countDocuments({ tenantId });
            if (totalEverCreated === 0) {
                products = await LoungeProduct.insertMany([
                    { tenantId, name: 'شاي فتلة', price: 10, type: 'order', isCountable: false, stock: 999 },
                    { tenantId, name: 'قهوة تركي', price: 15, type: 'order', isCountable: false, stock: 999 },
                    { tenantId, name: 'بيبسي كانز', price: 15, type: 'order', isCountable: true, stock: 24 },
                    { tenantId, name: 'كانز كولا', price: 15, type: 'order', isCountable: true, stock: 20 },
                    { tenantId, name: 'ريدبول مبرد', price: 45, type: 'order', isCountable: true, stock: 12 },
                    { tenantId, name: 'شيبسي عائلي', price: 12, type: 'order', isCountable: true, stock: 35 },
                    { tenantId, name: 'مياه معدنية', price: 7, type: 'order', isCountable: true, stock: 48 },
                    { tenantId, name: 'إتلاف ذراع تحكم', price: 150, type: 'penalty', isCountable: false, stock: 999 }
                ]);
            }
        }

        res.status(200).json({ status: 'success', data: products });
    } catch (error) {
        console.error('getLoungeProducts Error:', error);
        res.status(500).json({ error: 'فشل جلب المنيو' });
    }
};

export const saveLoungeProduct = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { id, name, price, type = 'order', isCountable = false, stock = 0 } = req.body || {};

        if (typeof name !== 'string' || !name.trim()) {
            return res.status(400).json({ error: 'اسم الصنف مطلوب' });
        }

        const numericPrice = Number(price);
        if (!Number.isFinite(numericPrice) || numericPrice < 0 || numericPrice > 100000) {
            return res.status(400).json({ error: 'سعر الصنف غير صالح' });
        }

        const cleanType = ['order', 'penalty'].includes(type) ? type : 'order';
        const countable = Boolean(isCountable);
        const numericStock = countable ? Math.max(0, parseInt(stock, 10) || 0) : 999;

        if (id && isValidObjectId(String(id))) {
            const updated = await LoungeProduct.findOneAndUpdate(
                { _id: id, tenantId },
                { name: name.trim().slice(0, 80), price: round2(numericPrice), type: cleanType, isCountable: countable, stock: numericStock },
                { new: true }
            );
            if (!updated) return res.status(404).json({ error: 'الصنف غير موجود' });
            return res.status(200).json({ status: 'success', data: updated });
        }

        const created = await LoungeProduct.create({
            tenantId,
            name: name.trim().slice(0, 80),
            price: round2(numericPrice),
            type: cleanType,
            isCountable: countable,
            stock: numericStock
        });

        res.status(201).json({ status: 'success', data: created });
    } catch (error) {
        console.error('saveLoungeProduct Error:', error);
        res.status(500).json({ error: 'فشل حفظ الصنف' });
    }
};

export const deleteLoungeProduct = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { id } = req.params;
        if (!isValidObjectId(String(id))) {
            return res.status(400).json({ error: 'معرّف الصنف غير صالح' });
        }
        await LoungeProduct.findOneAndUpdate({ _id: id, tenantId }, { isActive: false });
        res.status(200).json({ status: 'success', message: 'تم الحذف بنجاح' });
    } catch (error) {
        console.error('deleteLoungeProduct Error:', error);
        res.status(500).json({ error: 'فشل الحذف' });
    }
};

// ==========================================
// 4. مبيعات الكافيتريا المباشرة (مع دعم الطلبات الحرة + حفظ سجل الفاتورة + خصم ذري)
// ==========================================

export const createCafeDirectOrder = async (req, res) => {
    const deductedStockItems = [];
    try {
        const tenantId = getTenantId(req);
        const { items } = req.body || {};

        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ error: 'السلة فارغة' });
        }

        const activeShift = await LoungeShift.findOne({ tenantId, status: 'open' });
        if (!activeShift) {
            return res.status(400).json({ error: 'يجب فتح وردية صالة أولاً' });
        }

        let totalAmount = 0;
        const normalizedItems = [];

        for (const item of items) {
            const qty = parseInt(item.qty ?? 1, 10);
            if (!Number.isFinite(qty) || qty < 1 || qty > 100) {
                throw Object.assign(new Error('كمية الصنف في السلة غير صالحة'), { statusCode: 400 });
            }

            let finalName = typeof item.name === 'string' && item.name.trim()
                ? item.name.trim()
                : (typeof item.description === 'string' ? item.description.trim() : '');
            let finalPrice = Number(item.price);
            let cleanProductId = null;

            if (item.productId && isValidObjectId(String(item.productId))) {
                const stockResult = await deductProductStockAtomic(String(item.productId), tenantId, qty);
                if (stockResult.error) {
                    throw Object.assign(new Error(stockResult.error), { statusCode: 400 });
                }
                const prod = stockResult.product;
                if (stockResult.deducted) {
                    deductedStockItems.push({ productId: prod._id, qty });
                }
                cleanProductId = prod._id;
                finalName = prod.name;
                finalPrice = Number(prod.price);
            } else {
                // طلب حر (custom item) بدون بحث في LoungeProduct لمنع CastError
                if (!finalName) {
                    throw Object.assign(new Error('اسم الطلب الحر مطلوب'), { statusCode: 400 });
                }
                if (!Number.isFinite(finalPrice) || finalPrice < 0 || finalPrice > 100000) {
                    throw Object.assign(new Error('سعر الطلب الحر غير صالح'), { statusCode: 400 });
                }
            }

            const lineTotal = round2(finalPrice * qty);
            totalAmount = round2(totalAmount + lineTotal);
            normalizedItems.push({
                productId: cleanProductId,
                name: finalName.slice(0, 120),
                price: round2(finalPrice),
                qty,
                lineTotal
            });
        }

        const directOrder = await LoungeDirectOrder.create({
            tenantId,
            shiftId: activeShift._id,
            items: normalizedItems,
            totalAmount,
            createdBy: req.user ? req.user._id : null
        });

        await incrementShiftTotals(activeShift._id, tenantId, {
            directCafeSales: totalAmount,
            totalSales: totalAmount,
            expectedCash: totalAmount
        });

        res.status(201).json({
            status: 'success',
            total: totalAmount,
            orderId: directOrder._id,
            items: normalizedItems
        });
    } catch (error) {
        // استرداد أي مخزون تم خصمه قبل وقوع الخطأ
        for (const entry of deductedStockItems) {
            await restoreProductStockAtomic(entry.productId, getTenantId(req), entry.qty).catch(() => null);
        }
        const statusCode = error.statusCode || 500;
        if (statusCode === 500) console.error('createCafeDirectOrder Error:', error);
        res.status(statusCode).json({ error: error.message || 'فشل تسجيل مبيعات الكافيتريا' });
    }
};

// ==========================================
// 5. المرتجعات وإلغاء الجلسات لمدير الصالة (نظام الـ 3 أوامر الذكي)
// ==========================================

export const requestLoungeRefund = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { roomId, voidType } = req.body || {};

        if (!['time', 'all'].includes(voidType)) {
            return res.status(400).json({ error: 'نوع العملية غير صالح' });
        }

        if (!isValidObjectId(String(roomId))) {
            return res.status(400).json({ error: 'معرّف الغرفة غير صالح' });
        }

        const now = new Date();

        // استلام ذري للجلسة يمنع تداخل الإيقاف الطبيعي مع الإلغاء ومضاعفة العهدة
        const session = await LoungeSession.findOneAndUpdate(
            { tenantId, roomId, status: { $in: ['active', 'pending_void'] } },
            { $set: { status: 'closed', endTime: now } },
            { new: true }
        );
        if (!session) return res.status(409).json({ error: 'الغرفة غير مشغولة أو تم إغلاقها بالفعل' });

        const room = await LoungeRoom.findOne({ _id: roomId, tenantId });
        const activeShift = await LoungeShift.findOne({ tenantId, status: 'open' });
        const targetShiftId = activeShift ? activeShift._id : session.shiftId;

        const billing = calculateSessionBilling(session, room, now);

        session.timeCost = billing.timeCost;
        session.ordersCost = billing.ordersCost;
        session.totalPrice = billing.finalTotal;
        session.markModified('intervals');
        await session.save();

        // ترحيل المبلغ الكامل ذرياً في عهدة الكاشير لحين قرار المدير
        if (targetShiftId) {
            await incrementShiftTotals(targetShiftId, tenantId, {
                timeSales: billing.timeCost,
                ordersSales: billing.ordersCost,
                totalSales: billing.finalTotal,
                totalHoursBilled: billing.billedHours,
                expectedCash: billing.finalTotal
            });
        }

        // الأمر (2): إلغاء احتساب الوقت فقط مع محاسبة المشاريب وإتاحة الغرفة فوراً
        if (voidType === 'time') {
            const refund = await LoungeRefund.create({
                tenantId,
                shiftId: targetShiftId || null,
                sessionId: session._id,
                roomId,
                type: 'time',
                description: `إعفاء وتصفير وقت: ${room ? room.name : 'غرفة'} (${billing.totalActualMins} دقيقة)`,
                amount: billing.timeCost,
                timeAmount: billing.timeCost,
                ordersAmount: 0,
                billedHours: billing.billedHours,
                custodyHeld: Boolean(targetShiftId),
                status: 'pending'
            });

            const billData = {
                roomName: room ? room.name : 'غرفة',
                consoleType: session.consoleType,
                actualMinutes: billing.totalActualMins,
                billedMinutes: 0,
                timeCost: 0,
                ordersCost: billing.ordersCost,
                total: billing.ordersCost,
                intervalsDetails: [{ mode: 'وقت مصفر (بانتظار اعتماد المدير)', billedMins: 0, cost: 0 }],
                chargesDetails: billing.activeCharges
            };

            return res.status(200).json({
                status: 'success',
                message: 'تم إتاحة الغرفة ومحاسبة المشاريب، مع إبقاء قيمة الوقت في عهدة الكاشير لحين قرار المدير',
                data: refund,
                bill: billData
            });
        }

        // الأمر (3): إلغاء الغرفة بالكامل — المخزون والعهدة يظلان محجوزين لحين موافقة المدير
        const refund = await LoungeRefund.create({
            tenantId,
            shiftId: targetShiftId || null,
            sessionId: session._id,
            roomId,
            type: 'all',
            description: `إلغاء كامل للغرفة: ${room ? room.name : 'غرفة'} (وقت: ${billing.timeCost} + طلبات: ${billing.ordersCost})`,
            amount: billing.finalTotal,
            timeAmount: billing.timeCost,
            ordersAmount: billing.ordersCost,
            billedHours: billing.billedHours,
            custodyHeld: Boolean(targetShiftId),
            status: 'pending'
        });

        return res.status(200).json({
            status: 'success',
            message: 'تم إتاحة الغرفة فوراً، مع إبقاء المبلغ والمخزون في عهدة الكاشير لحين قرار المدير',
            data: refund,
            bill: null
        });
    } catch (error) {
        console.error('requestLoungeRefund Error:', error);
        res.status(500).json({ error: 'فشل معالجة طلب المرتجع' });
    }
};

export const getPendingLoungeRefunds = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const refunds = await LoungeRefund.find({ tenantId, status: 'pending' }).sort({ createdAt: -1 });
        res.status(200).json({ status: 'success', data: refunds });
    } catch (error) {
        console.error('getPendingLoungeRefunds Error:', error);
        res.status(500).json({ error: 'فشل جلب المرتجعات' });
    }
};

export const processLoungeRefund = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { refundId, action } = req.body || {};

        if (!['approve', 'reject'].includes(action)) {
            return res.status(400).json({ error: 'إجراء المعالجة غير صالح' });
        }

        // تحديث ذري يمنع المعالجة المزدوجة
        const refund = await LoungeRefund.findOneAndUpdate(
            { _id: refundId, tenantId, status: 'pending' },
            { $set: { status: action === 'approve' ? 'approved' : 'rejected' } },
            { new: true }
        );

        if (!refund) {
            const existing = await LoungeRefund.findOne({ _id: refundId, tenantId });
            if (!existing) return res.status(404).json({ error: 'طلب المرتجع غير موجود' });
            return res.status(409).json({ error: 'تمت معالجة طلب المرتجع مسبقاً' });
        }

        const session = refund.sessionId
            ? await LoungeSession.findOne({ _id: refund.sessionId, tenantId })
            : await LoungeSession.findOne({ tenantId, roomId: refund.roomId, status: 'pending_void' });

        if (action === 'approve') {
            // 1. خصم ذري للمبلغ المعفى من عهدة الكاشير + إعادة حساب العجز للورديات المغلقة
            if (refund.custodyHeld && refund.shiftId) {
                const deductTime = Number(refund.timeAmount) || 0;
                const deductOrders = Number(refund.ordersAmount) || 0;
                const deductTotal = Number(refund.amount) || (deductTime + deductOrders);
                const deductHours = Number(refund.billedHours) || 0;

                const updatedShift = await incrementShiftTotals(refund.shiftId, tenantId, {
                    timeSales: -deductTime,
                    ordersSales: -deductOrders,
                    totalSales: -deductTotal,
                    totalHoursBilled: -deductHours,
                    expectedCash: -deductTotal
                });

                if (updatedShift) {
                    const clampPatch = {};
                    if (updatedShift.timeSales < 0) clampPatch.timeSales = 0;
                    if (updatedShift.ordersSales < 0) clampPatch.ordersSales = 0;
                    if (updatedShift.totalSales < 0) clampPatch.totalSales = 0;
                    if (updatedShift.totalHoursBilled < 0) clampPatch.totalHoursBilled = 0;
                    if (updatedShift.expectedCash < 0) clampPatch.expectedCash = 0;

                    const finalExpected = clampPatch.expectedCash !== undefined ? clampPatch.expectedCash : updatedShift.expectedCash;
                    if (updatedShift.status === 'closed') {
                        clampPatch.difference = round2((updatedShift.actualCash || 0) - finalExpected);
                    }

                    if (Object.keys(clampPatch).length > 0) {
                        await LoungeShift.findOneAndUpdate(
                            { _id: updatedShift._id, tenantId },
                            { $set: clampPatch }
                        );
                    }
                }
            }

            // 2. تحديث الجلسة وإرجاع مخزون الأصناف المعدودة ذرياً في حالة الإلغاء الكامل فقط
            if (session) {
                if (refund.type === 'time') {
                    session.status = 'closed';
                    if (!session.endTime) session.endTime = new Date();
                    session.timeCost = 0;
                    session.totalPrice = session.ordersCost || 0;
                    await session.save();
                } else if (refund.type === 'all') {
                    for (const charge of session.charges || []) {
                        if (charge.status === 'active') {
                            if (charge.productId) {
                                await restoreProductStockAtomic(charge.productId, tenantId, Number(charge.qty || 1));
                            }
                            charge.status = 'refunded';
                        }
                    }
                    session.status = 'voided';
                    if (!session.endTime) session.endTime = new Date();
                    session.timeCost = 0;
                    session.ordersCost = 0;
                    session.totalPrice = 0;
                    session.markModified('charges');
                    await session.save();
                }
            }

            return res.status(200).json({
                status: 'success',
                message: refund.type === 'all'
                    ? 'تمت الموافقة وحذف المبلغ من عهدة الكاشير وإرجاع المنتجات المعدودة للمخزن'
                    : 'تمت الموافقة وحذف قيمة الوقت من عهدة الكاشير بنجاح'
            });
        }

        // حالة الرفض: تظل العهدة كاملة على الكاشير ولا يُرد المخزون
        if (!refund.sessionId && session && session.status === 'pending_void') {
            session.status = 'active';
            await session.save();
        }

        return res.status(200).json({
            status: 'success',
            message: 'تم رفض طلب المرتجع وإبقاء المبلغ محسوباً في عهدة الكاشير'
        });
    } catch (error) {
        console.error('processLoungeRefund Error:', error);
        res.status(500).json({ error: 'فشل معالجة المرتجع' });
    }
};

// ==========================================
// 6. التحقق وتحديث واستعادة الرقم السري لمدير الصالة
// ==========================================

export const verifyLoungePin = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { pin } = req.body || {};

        if (typeof pin !== 'string' && typeof pin !== 'number') {
            return res.status(400).json({ error: 'يرجى إدخال الرقم السري' });
        }

        const cleanInputPin = String(pin).trim();
        if (!cleanInputPin) {
            return res.status(400).json({ error: 'يرجى إدخال الرقم السري' });
        }

        const tenant = await Tenant.findById(tenantId).select('+loungePin');
        if (!tenant) {
            return res.status(404).json({ error: 'المنشأة غير موجودة' });
        }

        const storedPin = String(tenant.loungePin || '1234').trim();
        let isValid = false;

        if (isBcryptHash(storedPin)) {
            isValid = await bcrypt.compare(cleanInputPin, storedPin);
        } else {
            isValid = cleanInputPin === storedPin;
            if (isValid) {
                const hashed = await bcrypt.hash(cleanInputPin, 10);
                await Tenant.findByIdAndUpdate(tenantId, { $set: { loungePin: hashed } });
            }
        }

        if (!isValid) {
            return res.status(401).json({ error: 'الرقم السري غير صحيح' });
        }

        const managerToken = signLoungeManagerToken(tenant._id, req.user._id);
        return res.status(200).json({
            status: 'success',
            message: 'تم فتح لوحة المدير بنجاح',
            managerToken,
            expiresInMinutes: 30
        });
    } catch (error) {
        console.error('verifyLoungePin Error:', error);
        return res.status(500).json({ error: 'فشل التحقق من الرقم السري' });
    }
};

export const updateLoungePin = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { newPin } = req.body || {};

        const cleanNewPin = String(newPin ?? '').trim();
        if (!/^\d{4,8}$/.test(cleanNewPin)) {
            return res.status(400).json({ error: 'يجب أن يتكون الرقم السري من 4 إلى 8 أرقام فقط' });
        }

        const hashedPin = await bcrypt.hash(cleanNewPin, 10);
        const updated = await Tenant.findByIdAndUpdate(
            tenantId,
            { $set: { loungePin: hashedPin } },
            { new: true }
        );

        if (!updated) {
            return res.status(404).json({ error: 'تعذر العثور على المنشأة لحفظ الرقم السري' });
        }

        const managerToken = signLoungeManagerToken(updated._id, req.user._id);
        return res.status(200).json({
            status: 'success',
            message: 'تم تشفير وحفظ الرقم السري الجديد في قاعدة البيانات بنجاح',
            managerToken
        });
    } catch (error) {
        console.error('updateLoungePin Error:', error);
        return res.status(500).json({ error: 'فشل تحديث الرقم السري' });
    }
};

export const resetLoungePin = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { accountPassword, newPin } = req.body || {};

        if (req.user.role !== 'TENANT_OWNER' && req.user.role !== 'SUPER_ADMIN') {
            return res.status(403).json({ error: 'استعادة الرقم السري متاحة لمالك الصالة فقط' });
        }

        if (typeof accountPassword !== 'string' || !accountPassword) {
            return res.status(400).json({ error: 'يرجى إدخال كلمة مرور حساب المالك للتحقق' });
        }

        const cleanNewPin = String(newPin ?? '').trim();
        if (!/^\d{4,8}$/.test(cleanNewPin)) {
            return res.status(400).json({ error: 'يجب أن يتكون الرقم السري الجديد من 4 إلى 8 أرقام فقط' });
        }

        const user = await User.findById(req.user._id).select('+password');
        if (!user || !(await user.comparePassword(accountPassword))) {
            return res.status(401).json({ error: 'كلمة مرور حساب المالك غير صحيحة' });
        }

        const hashedPin = await bcrypt.hash(cleanNewPin, 10);
        const updated = await Tenant.findByIdAndUpdate(
            tenantId,
            { $set: { loungePin: hashedPin } },
            { new: true }
        );

        if (!updated) {
            return res.status(404).json({ error: 'تعذر العثور على المنشأة' });
        }

        const managerToken = signLoungeManagerToken(updated._id, req.user._id);
        return res.status(200).json({
            status: 'success',
            message: 'تمت استعادة وتعيين الرقم السري الجديد بنجاح',
            managerToken
        });
    } catch (error) {
        console.error('resetLoungePin Error:', error);
        return res.status(500).json({ error: 'فشل استعادة الرقم السري' });
    }
};

// تفريغ قسري (للمدير فقط) مع إرجاع المخزون المعدود للأصناف النشطة
export const forceReleaseRoom = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { roomId } = req.body || {};

        if (!isValidObjectId(String(roomId))) {
            return res.status(400).json({ error: 'معرّف الغرفة غير صالح' });
        }

        const stuckSessions = await LoungeSession.find({
            tenantId,
            roomId,
            status: { $in: ['active', 'pending_void'] }
        });

        for (const sess of stuckSessions) {
            for (const charge of sess.charges || []) {
                if (charge.status === 'active' && charge.productId) {
                    await restoreProductStockAtomic(charge.productId, tenantId, Number(charge.qty || 1));
                }
            }
        }

        await LoungeSession.updateMany(
            { tenantId, roomId, status: { $in: ['active', 'pending_void'] } },
            { $set: { status: 'voided', endTime: new Date() } }
        );

        res.status(200).json({ status: 'success', message: 'تم إفراغ الغرفة وإرجاع المخزون بنجاح' });
    } catch (error) {
        console.error('forceReleaseRoom Error:', error);
        res.status(500).json({ error: 'فشل تفريغ الغرفة' });
    }
};

// ==========================================
// 7. إدارة حسابات الكاشيرية (TENANT_STAFF)
// ==========================================

export const getLoungeStaff = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        if (!tenantId) return res.status(400).json({ error: 'تعذر تحديد هوية المنشأة' });

        const staff = await User.find({ tenantId, role: 'TENANT_STAFF' })
            .select('_id name phone email isActive createdAt')
            .sort({ createdAt: -1 });

        res.status(200).json({ status: 'success', data: staff });
    } catch (error) {
        console.error('getLoungeStaff Error:', error);
        res.status(500).json({ error: 'فشل جلب قائمة الكاشيرية' });
    }
};

export const createLoungeStaff = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        if (!tenantId) return res.status(400).json({ error: 'تعذر تحديد هوية المنشأة' });

        if (req.user?.role === 'TENANT_STAFF') {
            return res.status(403).json({ error: 'إضافة الكاشيرية متاحة لمالك الصالة فقط' });
        }

        const { name, phone, password, email } = req.body || {};
        if (typeof name !== 'string' || !name.trim() || typeof phone !== 'string' || !phone.trim() || typeof password !== 'string' || password.length < 4) {
            return res.status(400).json({ error: 'يرجى إدخال اسم الكاشير ورقم الموبايل وكلمة مرور (4 أحرف على الأقل)' });
        }

        const normalizedPhone = normalizePhone(phone, 'EG');
        if (!isValidPhone(normalizedPhone, 'EG')) {
            return res.status(400).json({ error: 'يرجى إدخال رقم موبايل مصري صحيح (مثال: 01012345678)' });
        }

        const variants = buildPhoneLookupVariants(normalizedPhone);
        const existingPhone = await User.findOne({ phone: { $in: variants } });
        if (existingPhone) {
            return res.status(400).json({ error: 'رقم الموبايل مسجل بالفعل لحساب آخر' });
        }

        const cleanEmail = (typeof email === 'string' && email.trim())
            ? email.toLowerCase().trim()
            : `staff.${normalizedPhone}@sarh.staff`;

        const existingEmail = await User.findOne({ email: cleanEmail });
        if (existingEmail) {
            return res.status(400).json({ error: 'البريد الإلكتروني مسجل بالفعل لحساب آخر' });
        }

        const staffUser = await User.create({
            name: name.trim(),
            phone: normalizedPhone,
            email: cleanEmail,
            password,
            role: 'TENANT_STAFF',
            tenantId,
            isActive: true
        });

        res.status(201).json({
            status: 'success',
            message: 'تم إنشاء حساب الكاشير بنجاح',
            data: {
                _id: staffUser._id,
                name: staffUser.name,
                phone: staffUser.phone,
                email: staffUser.email,
                isActive: staffUser.isActive,
                createdAt: staffUser.createdAt
            }
        });
    } catch (error) {
        console.error('createLoungeStaff Error:', error);
        res.status(500).json({ error: 'فشل إنشاء حساب الكاشير' });
    }
};

export const updateLoungeStaff = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { id } = req.params;
        if (!tenantId || !isValidObjectId(String(id))) {
            return res.status(400).json({ error: 'معرّف الكاشير غير صالح' });
        }

        if (req.user?.role === 'TENANT_STAFF') {
            return res.status(403).json({ error: 'تعديل حسابات الكاشيرية متاح لمالك الصالة فقط' });
        }

        const staffUser = await User.findOne({ _id: id, tenantId, role: 'TENANT_STAFF' }).select('+password');
        if (!staffUser) {
            return res.status(404).json({ error: 'حساب الكاشير غير موجود' });
        }

        const { name, isActive, password } = req.body || {};
        if (typeof name === 'string' && name.trim()) {
            staffUser.name = name.trim();
        }
        if (typeof isActive === 'boolean') {
            staffUser.isActive = isActive;
        }
        if (typeof password === 'string' && password.trim().length >= 4) {
            staffUser.password = password.trim();
        }

        await staffUser.save();

        res.status(200).json({
            status: 'success',
            message: 'تم تحديث بيانات الكاشير بنجاح',
            data: {
                _id: staffUser._id,
                name: staffUser.name,
                phone: staffUser.phone,
                email: staffUser.email,
                isActive: staffUser.isActive
            }
        });
    } catch (error) {
        console.error('updateLoungeStaff Error:', error);
        res.status(500).json({ error: 'فشل تحديث بيانات الكاشير' });
    }
};

export const deleteLoungeStaff = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const { id } = req.params;
        if (!tenantId || !isValidObjectId(String(id))) {
            return res.status(400).json({ error: 'معرّف الكاشير غير صالح' });
        }

        if (req.user?.role === 'TENANT_STAFF') {
            return res.status(403).json({ error: 'حذف حسابات الكاشيرية متاح لمالك الصالة فقط' });
        }

        const deleted = await User.findOneAndDelete({ _id: id, tenantId, role: 'TENANT_STAFF' });
        if (!deleted) {
            return res.status(404).json({ error: 'حساب الكاشير غير موجود' });
        }

        res.status(200).json({ status: 'success', message: 'تم حذف حساب الكاشير بنجاح' });
    } catch (error) {
        console.error('deleteLoungeStaff Error:', error);
        res.status(500).json({ error: 'فشل حذف حساب الكاشير' });
    }
};
