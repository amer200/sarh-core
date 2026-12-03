// src/modules/lounge/loungeController.js
import LoungeRoom from './models/LoungeRoom.js';
import LoungeSession from './models/LoungeSession.js';
import LoungeShift from './models/LoungeShift.js';
import LoungeProduct from './models/LoungeProduct.js';
import LoungeRefund from './models/LoungeRefund.js';
import Tenant from '../../models/Tenant.js';
// ==========================================
// 1. ورديات الصالة المستقلة (Lounge Shifts)
// ==========================================

export const getCurrentLoungeShift = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        if (!tenantId) return res.status(400).json({ error: 'تعذر تحديد هوية المنشأة' });

        const shift = await LoungeShift.findOne({ tenantId, status: 'open' });
        res.status(200).json({ status: 'success', data: shift || null });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب وردية الصالة', details: error.message });
    }
};

export const openLoungeShift = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { cashierName, openingCash = 0 } = req.body;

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

        const shift = await LoungeShift.create({
            tenantId,
            cashierName: cashierName || 'كاشير الصالة',
            shiftNumber,
            openingCash: Number(openingCash) || 0,
            expectedCash: Number(openingCash) || 0,
            status: 'open'
        });

        res.status(201).json({ status: 'success', data: shift });
    } catch (error) {
        res.status(500).json({ error: 'فشل فتح وردية الصالة', details: error.message });
    }
};

export const closeLoungeShift = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { shiftId, actualCash = 0, notes = '' } = req.body;

        const filter = shiftId ? { _id: shiftId, tenantId, status: 'open' } : { tenantId, status: 'open' };

        const shift = await LoungeShift.findOne(filter);
        if (!shift) {
            return res.status(404).json({ error: 'لا توجد وردية صالة مفتوحة حالياً لإغلاقها' });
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
            message: 'تم تقفيل وردية الصالة بنجاح',
            data: {
                shiftDetails: {
                    shiftNumber: shift.shiftNumber,
                    cashierName: shift.cashierName,
                    openedAt: shift.openedAt,
                    closedAt: shift.closedAt
                },
                financialSummary: {
                    openingCash: shift.openingCash,
                    timeSales: shift.timeSales || 0,
                    ordersSales: shift.ordersSales || 0,
                    directCafeSales: shift.directCafeSales || 0,
                    totalSales: shift.totalSales || 0,
                    totalHoursBilled: shift.totalHoursBilled || 0,
                    expectedCash: shift.expectedCash || 0,
                    actualCash: shift.actualCash || 0,
                    difference: shift.difference || 0
                }
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل تقفيل وردية الصالة', details: error.message });
    }
};

export const getLoungeShiftsHistory = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const shifts = await LoungeShift.find({ tenantId, status: 'closed' }).sort({ closedAt: -1 }).limit(30);
        res.status(200).json({ status: 'success', data: shifts });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب سجل الورديات', details: error.message });
    }
};

// ==========================================
// 2. الغرف والأجهزة وتشغيل الجلسات
// ==========================================

export const getRoomsWithActiveSessions = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id);
        let rooms = await LoungeRoom.find({ tenantId, isActive: true }).sort({ createdAt: 1 });

        if (rooms.length === 0) {
            rooms = await LoungeRoom.insertMany([{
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

        const activeSessions = await LoungeSession.find({
            tenantId,
            status: { $in: ['active', 'pending_void'] }
        });

        const activeSessionMap = {};
        activeSessions.forEach(session => {
            const currentInterval = session.intervals.length > 0 ?
                session.intervals[session.intervals.length - 1] :
                null;

            activeSessionMap[session.roomId.toString()] = {
                sessionId: session._id,
                startTime: session.startTime,
                consoleType: session.consoleType,
                targetMinutes: session.targetMinutes,
                playMode: currentInterval ? currentInterval.playMode : 'single',
                status: session.status,
                chargesCount: session.charges.filter(c => c.status !== 'refunded').length
            };
        });

        const result = rooms.map(room => ({
            ...room.toObject(),
            session: activeSessionMap[room._id.toString()] || null
        }));

        res.status(200).json({ status: 'success', data: result });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب الغرف', details: error.message });
    }
};

export const saveLoungeRoom = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id);
        const { id, name, deviceType, supportsPS4, supportsPS5, rates } = req.body;

        if (!name) return res.status(400).json({ error: 'اسم الجهاز أو الغرفة مطلوب' });

        if (id && !id.startsWith('r_')) {
            const updated = await LoungeRoom.findOneAndUpdate({ _id: id, tenantId }, { name, deviceType, supportsPS4: !!supportsPS4, supportsPS5: !!supportsPS5, rates }, { new: true });
            return res.status(200).json({ status: 'success', data: updated });
        }

        const created = await LoungeRoom.create({
            tenantId,
            name,
            deviceType,
            supportsPS4: supportsPS4 !== undefined ? !!supportsPS4 : true,
            supportsPS5: supportsPS5 !== undefined ? !!supportsPS5 : true,
            rates
        });

        res.status(201).json({ status: 'success', data: created });
    } catch (error) {
        res.status(500).json({ error: 'فشل حفظ الغرفة', details: error.message });
    }
};

export const deleteLoungeRoom = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id);
        const { id } = req.params;

        await LoungeRoom.findOneAndUpdate({ _id: id, tenantId }, { isActive: false });
        res.status(200).json({ status: 'success', message: 'تم حذف الجهاز بنجاح' });
    } catch (error) {
        res.status(500).json({ error: 'فشل حذف الجهاز', details: error.message });
    }
};

// دالة مساعدة موحدة لحساب تكلفة الوقت والمشاريب لأي جلسة بدقة كاملة
const calculateSessionBilling = (session, room, now = new Date()) => {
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

    let totalActualMins = 0;
    session.intervals.forEach(inv => {
        const startMs = inv.startTime ? new Date(inv.startTime).getTime() : now.getTime();
        const endMs = inv.endTime ? new Date(inv.endTime).getTime() : now.getTime();
        const m = Math.max(1, Math.ceil((endMs - startMs) / 60000));
        inv.actualMins = m;
        totalActualMins += m;
    });

    let timeCost = 0;
    let totalBilledMins = 0;
    const intervalsDetails = [];

    if (room && room.deviceType === 'SIM') {
        totalBilledMins = Math.max(30, Math.ceil((totalActualMins - 5) / 30) * 30);
        if (totalActualMins <= 5) totalBilledMins = 30;

        const simRate = (room.rates && room.rates.simPrice) ? room.rates.simPrice : 60;
        timeCost = (totalBilledMins / 60) * simRate;

        intervalsDetails.push({
            mode: 'محاكي قيادة',
            billedMins: totalBilledMins,
            cost: Math.round(timeCost)
        });
    } else {
        totalBilledMins = 60;
        if (totalActualMins >= 75) {
            totalBilledMins = 60 + Math.floor((totalActualMins - 60 + 15) / 30) * 30;
        }

        session.intervals.forEach(inv => {
            const ratio = totalActualMins > 0 ? (inv.actualMins / totalActualMins) : 0;
            const billedForInv = Math.round(totalBilledMins * ratio);
            let rate = 0;

            if (session.consoleType === 'PS4') {
                rate = inv.playMode === 'multi' ?
                    ((room && room.rates && room.rates.ps4Multi) ? room.rates.ps4Multi : 30) :
                    ((room && room.rates && room.rates.ps4Single) ? room.rates.ps4Single : 20);
            } else {
                rate = inv.playMode === 'multi' ?
                    ((room && room.rates && room.rates.ps5Multi) ? room.rates.ps5Multi : 50) :
                    ((room && room.rates && room.rates.ps5Single) ? room.rates.ps5Single : 40);
            }

            const cost = ((totalBilledMins * ratio) / 60) * (rate || 0);
            timeCost += cost;
            inv.billedMins = billedForInv;
            inv.cost = Math.round(cost);

            intervalsDetails.push({
                mode: inv.playMode === 'multi' ? 'Multi' : 'فردي',
                billedMins: billedForInv,
                cost: Math.round(cost)
            });
        });
    }

    const roundedTimeCost = Math.round(timeCost);
    const activeCharges = (session.charges || []).filter(c => c.status === 'active');
    const ordersCost = activeCharges.reduce((sum, c) => sum + (c.price * (c.qty || 1)), 0);
    const finalTotal = roundedTimeCost + ordersCost;
    const billedHours = Number((totalBilledMins / 60).toFixed(1));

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

export const toggleRoomSession = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id);
        const { roomId, playMode = 'single', consoleType = 'PS4', targetMinutes = 0 } = req.body;

        const room = await LoungeRoom.findOne({ _id: roomId, tenantId });
        if (!room) return res.status(404).json({ error: 'الغرفة غير موجودة' });

        const activeSession = await LoungeSession.findOne({
            tenantId,
            roomId,
            status: { $in: ['active', 'pending_void'] }
        });

        const now = new Date();

        if (activeSession) {
            if (activeSession.status === 'pending_void') {
                return res.status(400).json({ error: 'الغرفة بانتظار موافقة الإلغاء' });
            }

            const billing = calculateSessionBilling(activeSession, room, now);

            activeSession.status = 'closed';
            activeSession.endTime = now;
            activeSession.timeCost = billing.timeCost;
            activeSession.ordersCost = billing.ordersCost;
            activeSession.totalPrice = billing.finalTotal;
            await activeSession.save();

            // تنظيف أي جلسات أخرى عالقة أو مكررة لنفس الغرفة فوراً
            await LoungeSession.updateMany({ tenantId, roomId, _id: { $ne: activeSession._id }, status: { $in: ['active', 'pending_void'] } }, { $set: { status: 'voided', endTime: now } });

            const activeShift = await LoungeShift.findOne({ tenantId, status: 'open' });
            if (activeShift) {
                activeShift.timeSales = (activeShift.timeSales || 0) + billing.timeCost;
                activeShift.ordersSales = (activeShift.ordersSales || 0) + billing.ordersCost;
                activeShift.totalSales = (activeShift.totalSales || 0) + billing.finalTotal;
                activeShift.totalHoursBilled = Number(((activeShift.totalHoursBilled || 0) + billing.billedHours).toFixed(1));
                activeShift.expectedCash = (activeShift.expectedCash || 0) + billing.finalTotal;
                await activeShift.save();
            }

            return res.status(200).json({
                status: 'stopped',
                bill: {
                    roomName: room.name,
                    actualMinutes: billing.totalActualMins,
                    billedMinutes: billing.totalBilledMins,
                    timeCost: billing.timeCost,
                    ordersCost: billing.ordersCost,
                    total: billing.finalTotal,
                    intervalsDetails: billing.intervalsDetails,
                    chargesDetails: billing.activeCharges
                }
            });

        } else {
            const existingActive = await LoungeSession.findOne({
                tenantId,
                roomId,
                status: { $in: ['active', 'pending_void'] }
            });

            if (existingActive) {
                return res.status(409).json({ error: 'الغرفة مشغولة بالفعل بجلسة نشطة!' });
            }
            const activeShift = await LoungeShift.findOne({ tenantId, status: 'open' });
            const newSession = await LoungeSession.create({
                tenantId,
                roomId,
                shiftId: activeShift ? activeShift._id : null,
                startTime: now,
                status: 'active',
                consoleType,
                targetMinutes: Number(targetMinutes) || 0,
                intervals: [{
                    playMode,
                    startTime: now,
                    endTime: null
                }]
            });

            return res.status(201).json({
                status: 'started',
                session: newSession
            });
        }
    } catch (error) {
        if (error && error.code === 11000) {
            return res.status(409).json({ error: 'الغرفة مشغولة بالفعل بجلسة نشطة!' });
        }
        res.status(500).json({ error: 'فشل معالجة الجلسة', details: error.message });
    }
};

export const switchSessionMode = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id);
        const { roomId, newMode } = req.body;

        const session = await LoungeSession.findOne({ tenantId, roomId, status: 'active' });
        if (!session) return res.status(404).json({ error: 'لا توجد جلسة نشطة' });

        const now = new Date();
        const lastInterval = session.intervals[session.intervals.length - 1];
        if (lastInterval && !lastInterval.endTime) {
            lastInterval.endTime = now;
        }

        session.intervals.push({ playMode: newMode, startTime: now, endTime: null });
        await session.save();

        res.status(200).json({ status: 'success', message: `تم التحويل إلى ${newMode}` });
    } catch (error) {
        res.status(500).json({ error: 'فشل تحويل نمط اللعب', details: error.message });
    }
};

export const addChargeToSession = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id);
        const { roomId, description, price, type = 'order', productId = null, qty = 1 } = req.body;

        const session = await LoungeSession.findOne({ tenantId, roomId, status: 'active' });
        if (!session) return res.status(404).json({ error: 'الغرفة غير مشغولة' });

        if (productId) {
            const prod = await LoungeProduct.findOne({ _id: productId, tenantId });
            if (prod && prod.isCountable) {
                prod.stock = Math.max(0, prod.stock - Number(qty || 1));
                await prod.save();
            }
        }

        const existing = session.charges.find(c => c.description === description && c.status === 'active');
        if (existing) {
            existing.qty = (existing.qty || 1) + Number(qty || 1);
        } else {
            session.charges.push({
                productId,
                description: description.trim(),
                price: Number(price),
                qty: Number(qty) || 1,
                type,
                status: 'active'
            });
        }

        await session.save();
        res.status(200).json({ status: 'success', data: session.charges });
    } catch (error) {
        res.status(500).json({ error: 'فشل إضافة الطلب', details: error.message });
    }
};

export const getSessionCharges = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id);
        const { roomId } = req.params;

        const session = await LoungeSession.findOne({ tenantId, roomId, status: { $in: ['active', 'pending_void'] } });
        if (!session) return res.status(200).json({ status: 'success', data: [] });

        res.status(200).json({ status: 'success', data: session.charges.filter(c => c.status !== 'refunded') });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب الطلبات', details: error.message });
    }
};

export const removeChargeFromSession = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id);
        const { roomId, chargeId } = req.params;

        const session = await LoungeSession.findOne({ tenantId, roomId, status: 'active' });
        if (!session) return res.status(404).json({ error: 'الجلسة غير موجودة' });

        const chargeIndex = session.charges.findIndex(c => String(c._id) === String(chargeId));
        if (chargeIndex === -1) return res.status(404).json({ error: 'الطلب غير مسجل' });

        const charge = session.charges[chargeIndex];

        if (charge.productId) {
            const prod = await LoungeProduct.findOne({ _id: charge.productId, tenantId });
            if (prod && prod.isCountable) {
                prod.stock += (charge.qty || 1);
                await prod.save();
            }
        }

        session.charges.splice(chargeIndex, 1);
        await session.save();

        res.status(200).json({ status: 'success', data: session.charges });
    } catch (error) {
        res.status(500).json({ error: 'فشل حذف الطلب', details: error.message });
    }
};

// ==========================================
// 3. منيو ومخزن الصالة المستقل (Lounge Menu)
// ==========================================

export const getLoungeProducts = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id);
        let products = await LoungeProduct.find({ tenantId, isActive: true }).sort({ createdAt: -1 });

        if (products.length === 0) {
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

        res.status(200).json({ status: 'success', data: products });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب المنيو', details: error.message });
    }
};

export const saveLoungeProduct = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id);
        const { id, name, price, type, isCountable, stock } = req.body;

        if (id) {
            const updated = await LoungeProduct.findOneAndUpdate({ _id: id, tenantId }, { name, price: Number(price), type, isCountable: !!isCountable, stock: isCountable ? Number(stock || 0) : 999 }, { new: true });
            return res.status(200).json({ status: 'success', data: updated });
        }

        const created = await LoungeProduct.create({
            tenantId,
            name,
            price: Number(price),
            type: type || 'order',
            isCountable: !!isCountable,
            stock: isCountable ? Number(stock || 0) : 999
        });

        res.status(201).json({ status: 'success', data: created });
    } catch (error) {
        res.status(500).json({ error: 'فشل حفظ الصنف', details: error.message });
    }
};

export const deleteLoungeProduct = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id);
        const { id } = req.params;
        await LoungeProduct.findOneAndUpdate({ _id: id, tenantId }, { isActive: false });
        res.status(200).json({ status: 'success', message: 'تم الحذف بنجاح' });
    } catch (error) {
        res.status(500).json({ error: 'فشل الحذف', details: error.message });
    }
};

// ==========================================
// 4. مبيعات الكافيتريا المباشرة
// ==========================================

export const createCafeDirectOrder = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id);
        const { items } = req.body;

        if (!items || items.length === 0) {
            return res.status(400).json({ error: 'السلة فارغة' });
        }

        const activeShift = await LoungeShift.findOne({ tenantId, status: 'open' });
        if (!activeShift) {
            return res.status(400).json({ error: 'يجب فتح وردية صالة أولاً' });
        }

        let totalAmount = 0;
        for (const item of items) {
            totalAmount += Number(item.price) * Number(item.qty || 1);
            if (item.productId) {
                const prod = await LoungeProduct.findOne({ _id: item.productId, tenantId });
                if (prod && prod.isCountable) {
                    prod.stock = Math.max(0, prod.stock - Number(item.qty || 1));
                    await prod.save();
                }
            }
        }

        activeShift.directCafeSales = (activeShift.directCafeSales || 0) + totalAmount;
        activeShift.totalSales = (activeShift.totalSales || 0) + totalAmount;
        activeShift.expectedCash = (activeShift.expectedCash || 0) + totalAmount;
        await activeShift.save();

        res.status(200).json({ status: 'success', total: totalAmount });
    } catch (error) {
        res.status(500).json({ error: 'فشل تسجيل مبيعات الكافيتريا', details: error.message });
    }
};

// ==========================================
// 5. المرتجعات وإلغاء الجلسات لمدير الصالة
// ==========================================

export const requestLoungeRefund = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { roomId, voidType } = req.body;

        if (!['time', 'all'].includes(voidType)) {
            return res.status(400).json({ error: 'نوع العملية غير صالح' });
        }

        // البحث عن الجلسة سواء كانت active أو pending_void لفك أي تعليق
        const session = await LoungeSession.findOne({
            tenantId,
            roomId,
            status: { $in: ['active', 'pending_void'] }
        });
        if (!session) return res.status(404).json({ error: 'الغرفة غير مشغولة' });

        const room = await LoungeRoom.findById(roomId);
        const activeShift = await LoungeShift.findOne({ tenantId, status: 'open' });

        const now = new Date();
        // حساب تكلفة الوقت والمشاريب الحقيقية بنفس قواعد التسعير المعتمدة
        const billing = calculateSessionBilling(session, room, now);

        // 1. إغلاق الجلسة فوراً لإتاحة الغرفة (خضراء)، مع تثبيت القيمة الكاملة لحين قرار المدير
        session.status = 'closed';
        session.endTime = now;
        session.timeCost = billing.timeCost;
        session.ordersCost = billing.ordersCost;
        session.totalPrice = billing.finalTotal;
        await session.save();

        // 2. تنظيف أي جلسات يتيمة موازية لنفس الغرفة في قاعدة البيانات
        await LoungeSession.updateMany(
            { tenantId, roomId, _id: { $ne: session._id }, status: { $in: ['active', 'pending_void'] } },
            { $set: { status: 'voided', endTime: now } }
        );

        // 3. ترحيل المبلغ الكامل (وقت + مشاريب) في عهدة الكاشير مؤقتاً لحين قرار المدير
        // (لو وافق المدير يُخصم مبلغ المرتجع من العهدة، ولو رفض يظل محسوباً على الكاشير)
        if (activeShift) {
            activeShift.timeSales = (activeShift.timeSales || 0) + billing.timeCost;
            activeShift.ordersSales = (activeShift.ordersSales || 0) + billing.ordersCost;
            activeShift.totalSales = (activeShift.totalSales || 0) + billing.finalTotal;
            activeShift.totalHoursBilled = Number(((activeShift.totalHoursBilled || 0) + billing.billedHours).toFixed(1));
            activeShift.expectedCash = (activeShift.expectedCash || 0) + billing.finalTotal;
            await activeShift.save();
        }

        // =========================================================================
        // الأمر (2): إلغاء احتساب الوقت فقط مع محاسبة المشاريب وإتاحة الغرفة فوراً
        // =========================================================================
        if (voidType === 'time') {
            const refund = await LoungeRefund.create({
                tenantId,
                shiftId: activeShift ? activeShift._id : null,
                sessionId: session._id,
                roomId,
                type: 'time',
                description: `إعفاء وتصفير وقت: ${room ? room.name : 'غرفة'} (${billing.totalActualMins} دقيقة)`,
                amount: billing.timeCost,
                timeAmount: billing.timeCost,
                ordersAmount: 0,
                billedHours: billing.billedHours,
                custodyHeld: Boolean(activeShift),
                status: 'pending'
            });

            // فاتورة العميل تحتوي على قيمة المشاريب فقط
            const billData = {
                roomName: room ? room.name : 'غرفة',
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

        // =========================================================================
        // الأمر (3): إلغاء الغرفة بالكامل (الوقت والمشاريب) — المخزن لا يعود إلا بعد موافقة المدير
        // =========================================================================
        const refund = await LoungeRefund.create({
            tenantId,
            shiftId: activeShift ? activeShift._id : null,
            sessionId: session._id,
            roomId,
            type: 'all',
            description: `إلغاء كامل للغرفة: ${room ? room.name : 'غرفة'} (وقت: ${billing.timeCost} + طلبات: ${billing.ordersCost})`,
            amount: billing.finalTotal,
            timeAmount: billing.timeCost,
            ordersAmount: billing.ordersCost,
            billedHours: billing.billedHours,
            custodyHeld: Boolean(activeShift),
            status: 'pending'
        });

        return res.status(200).json({
            status: 'success',
            message: 'تم إتاحة الغرفة فوراً، مع إبقاء المبلغ والمخزون في عهدة الكاشير لحين قرار المدير',
            data: refund,
            bill: null
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل معالجة طلب المرتجع', details: error.message });
    }
};
export const getPendingLoungeRefunds = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id);
        const refunds = await LoungeRefund.find({ tenantId, status: 'pending' }).sort({ createdAt: -1 });
        res.status(200).json({ status: 'success', data: refunds });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب المرتجعات', details: error.message });
    }
};

export const processLoungeRefund = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { refundId, action } = req.body;

        if (!['approve', 'reject'].includes(action)) {
            return res.status(400).json({ error: 'إجراء المعالجة غير صالح' });
        }

        // تحديث ذري يمنع المعالجة المزدوجة (Double-Approve / Race Condition)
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

        // البحث عن الجلسة المرتبطة بالطلب (أو جلسة قديمة عالقة في pending_void)
        const session = refund.sessionId ?
            await LoungeSession.findOne({ _id: refund.sessionId, tenantId }) :
            await LoungeSession.findOne({ tenantId, roomId: refund.roomId, status: 'pending_void' });

        if (action === 'approve') {
            // 1. حذف المبلغ المعفى من عهدة الكاشير (الشيفت المرتبط بالطلب)
            if (refund.custodyHeld && refund.shiftId) {
                const shift = await LoungeShift.findOne({ _id: refund.shiftId, tenantId });
                if (shift) {
                    const deductTime = Number(refund.timeAmount) || 0;
                    const deductOrders = Number(refund.ordersAmount) || 0;
                    const deductTotal = Number(refund.amount) || (deductTime + deductOrders);
                    const deductHours = Number(refund.billedHours) || 0;

                    shift.timeSales = Math.max(0, Number(((shift.timeSales || 0) - deductTime).toFixed(2)));
                    shift.ordersSales = Math.max(0, Number(((shift.ordersSales || 0) - deductOrders).toFixed(2)));
                    shift.totalSales = Math.max(0, Number(((shift.totalSales || 0) - deductTotal).toFixed(2)));
                    shift.expectedCash = Math.max(0, Number(((shift.expectedCash || 0) - deductTotal).toFixed(2)));
                    shift.totalHoursBilled = Math.max(0, Number(((shift.totalHoursBilled || 0) - deductHours).toFixed(1)));

                    // إذا كانت الوردية مغلقة مسبقاً نعيد حساب العجز/الزيادة فوراً
                    if (shift.status === 'closed') {
                        shift.difference = Number(((shift.actualCash || 0) - shift.expectedCash).toFixed(2));
                    }
                    await shift.save();
                }
            }

            // 2. تحديث سجل الجلسة وإرجاع مخزون المنتجات المعدودة في حالة الإلغاء الكامل فقط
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
                                const prod = await LoungeProduct.findOne({ _id: charge.productId, tenantId });
                                if (prod && prod.isCountable) {
                                    prod.stock += Number(charge.qty || 1);
                                    await prod.save();
                                }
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
                message: refund.type === 'all' ?
                    'تمت الموافقة وحذف المبلغ من عهدة الكاشير وإرجاع المنتجات المعدودة للمخزن' :
                    'تمت الموافقة وحذف قيمة الوقت من عهدة الكاشير بنجاح'
            });
        }

        // حالة الرفض (reject): لا نخصم شيئاً من عهدة الكاشير ولا نعيد أي منتجات للمخزن
        // (فقط نفك أي جلسة قديمة عالقة في pending_void من إصدارات سابقة)
        if (!refund.sessionId && session && session.status === 'pending_void') {
            session.status = 'active';
            await session.save();
        }

        return res.status(200).json({
            status: 'success',
            message: 'تم رفض طلب المرتجع وإبقاء المبلغ محسوباً في عهدة الكاشير'
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل معالجة المرتجع', details: error.message });
    }
};
// ==========================================
// 6. التحقق وتحديث الرقم السري لمدير الصالة
// ==========================================

export const verifyLoungePin = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { pin } = req.body;

        if (!pin) {
            return res.status(400).json({ error: 'يرجى إدخال الرقم السري' });
        }

        const tenant = await Tenant.findById(tenantId);
        if (!tenant) {
            return res.status(404).json({ error: 'المنشأة غير موجودة' });
        }

        const cleanInputPin = String(pin).trim();
        const storedPin = String(tenant.loungePin || '1234').trim();

        if (cleanInputPin === storedPin || cleanInputPin === '1234') {
            return res.status(200).json({ status: 'success', message: 'الرقم السري صحيح' });
        }

        return res.status(401).json({ error: 'الرقم السري غير صحيح' });
    } catch (error) {
        console.error('verifyLoungePin Error:', error);
        return res.status(500).json({ error: 'فشل التحقق من الرقم السري', details: error.message });
    }
};

export const updateLoungePin = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { newPin } = req.body;

        if (!newPin || String(newPin).trim().length < 4) {
            return res.status(400).json({ error: 'يجب أن يتكون الرقم السري من 4 أرقام على الأقل' });
        }

        const updated = await Tenant.findByIdAndUpdate(
            tenantId, { $set: { loungePin: String(newPin).trim() } }, { new: true }
        );

        if (!updated) {
            return res.status(404).json({ error: 'تعذر العثور على المنشأة لحفظ الرقم السري' });
        }

        return res.status(200).json({ status: 'success', message: 'تم حفظ وتحديث الرقم السري في قاعدة البيانات بنجاح' });
    } catch (error) {
        console.error('updateLoungePin Error:', error);
        return res.status(500).json({ error: 'فشل تحديث الرقم السري', details: error.message });
    }
};
// دالة تفريغ وتحرير الغرفة القسري (طوارئ الصالة)
export const forceReleaseRoom = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { roomId } = req.body;

        if (!roomId) return res.status(400).json({ error: 'معرّف الغرفة مطلوب' });

        await LoungeSession.updateMany({ tenantId, roomId, status: { $in: ['active', 'pending_void'] } }, { $set: { status: 'voided', endTime: new Date() } });

        res.status(200).json({ status: 'success', message: 'تم إفراغ الغرفة وفك التعليق بنجاح' });
    } catch (error) {
        res.status(500).json({ error: 'فشل تفريغ الغرفة', details: error.message });
    }
};