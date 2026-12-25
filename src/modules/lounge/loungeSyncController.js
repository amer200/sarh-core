// src/modules/lounge/loungeSyncController.js
import mongoose from 'mongoose';
import LoungeRoom from './models/LoungeRoom.js';
import LoungeSession from './models/LoungeSession.js';
import LoungeShift from './models/LoungeShift.js';
import LoungeProduct from './models/LoungeProduct.js';
import LoungeRefund from './models/LoungeRefund.js';
import LoungeDirectOrder from './models/LoungeDirectOrder.js';
import LoungeSyncOp from './models/LoungeSyncOp.js';
import {
    round2,
    calculateSessionBilling,
    incrementShiftTotals,
    deductProductStockAtomic,
    restoreProductStockAtomic
} from './loungeController.js';

const getTenantId = (req) => req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);

const isValidObjectId = (val) =>
    typeof val === 'string' &&
    mongoose.Types.ObjectId.isValid(val) &&
    String(new mongoose.Types.ObjectId(val)) === val;

const MAX_BATCH_OPS = 200;
const MAX_PAST_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_FUTURE_MS = 10 * 60 * 1000; // 10 minutes clock skew tolerance

const sanitizeClientDate = (rawTimestamp) => {
    const nowMs = Date.now();
    const parsed = rawTimestamp ? new Date(rawTimestamp).getTime() : NaN;
    if (!Number.isFinite(parsed)) return new Date(nowMs);
    if (parsed > nowMs + MAX_FUTURE_MS) return new Date(nowMs);
    if (parsed < nowMs - MAX_PAST_MS) return new Date(nowMs);
    return new Date(parsed);
};

const clampEndAfterStart = (startDate, candidateEnd) => {
    const startMs = startDate ? new Date(startDate).getTime() : 0;
    const endMs = candidateEnd ? new Date(candidateEnd).getTime() : Date.now();
    if (!Number.isFinite(startMs) || startMs <= 0) return new Date(endMs);
    return new Date(Math.max(startMs + 1000, endMs));
};

// خصم مخزون مرن للمزامنة الأوفلاين: لا يعطل ترحيل عملية بيع نقدية تمت بالفعل
const deductProductStockForSync = async (productId, tenantId, qty) => {
    if (!isValidObjectId(String(productId))) {
        return { product: null, warning: null };
    }

    const strict = await deductProductStockAtomic(String(productId), tenantId, qty);
    if (!strict.error) {
        return { product: strict.product, warning: null };
    }

    const product = await LoungeProduct.findOne({ _id: productId, tenantId });
    if (!product) {
        return { product: null, warning: 'الصنف لم يعد موجوداً في المنيو، تم ترحيل البيع بالبيانات المسجلة أوفلاين' };
    }

    if (product.isCountable) {
        const previousStock = Number(product.stock || 0);
        await LoungeProduct.findOneAndUpdate(
            { _id: product._id, tenantId },
            { $set: { stock: 0 } }
        );
        return {
            product,
            warning: `تنبيه مخزون أثناء المزامنة: (${product.name}) المطلوب ${qty} والمتاح كان ${previousStock}، تم تصفير الرصيد وترحيل البيع`
        };
    }

    return { product, warning: null };
};

const executeSingleOp = async ({ tenantId, userId, op, opDate }) => {
    const { type, payload = {} } = op;
    const warnings = [];

    switch (type) {
        case 'SHIFT_OPEN': {
            const numericOpening = Number(payload.openingCash ?? 0);
            if (!Number.isFinite(numericOpening) || numericOpening < 0 || numericOpening > 1000000) {
                throw Object.assign(new Error('الرصيد الافتتاحي بالدرج غير صالح'), { statusCode: 400 });
            }

            const existingShift = await LoungeShift.findOne({ tenantId, status: 'open' });
            if (existingShift) {
                return {
                    shiftId: String(existingShift._id),
                    reusedExistingShift: true,
                    warnings
                };
            }

            const count = await LoungeShift.countDocuments({ tenantId });
            const shiftNumber = `LSH-${String(count + 1).padStart(4, '0')}`;
            const cleanCashier =
                typeof payload.cashierName === 'string' && payload.cashierName.trim()
                    ? payload.cashierName.trim().slice(0, 80)
                    : 'كاشير الصالة';

            const shift = await LoungeShift.create({
                tenantId,
                cashierName: cleanCashier,
                shiftNumber,
                openedAt: opDate,
                openingCash: round2(numericOpening),
                expectedCash: round2(numericOpening),
                status: 'open'
            });

            return {
                shiftId: String(shift._id),
                shiftNumber: shift.shiftNumber,
                warnings
            };
        }

        case 'SESSION_START': {
            const { roomId, playMode = 'single', consoleType = 'PS4', targetMinutes = 0 } = payload;
            if (!isValidObjectId(String(roomId))) {
                throw Object.assign(new Error('معرّف الغرفة غير صالح'), { statusCode: 400 });
            }

            const activeShift = await LoungeShift.findOne({ tenantId, status: 'open' });
            if (!activeShift) {
                throw Object.assign(new Error('لا توجد وردية مفتوحة لبدء الجلسة'), { statusCode: 400 });
            }

            const room = await LoungeRoom.findOne({ _id: roomId, tenantId, isActive: true });
            if (!room) {
                throw Object.assign(new Error('الغرفة غير موجودة'), { statusCode: 404 });
            }

            const existingSession = await LoungeSession.findOne({
                tenantId,
                roomId: room._id,
                status: { $in: ['active', 'pending_void'] }
            });
            if (existingSession) {
                throw Object.assign(new Error('الغرفة مشغولة بالفعل بجلسة نشطة على السيرفر'), { statusCode: 409 });
            }

            const cleanMode = ['single', 'multi'].includes(playMode) ? playMode : 'single';
            const cleanConsole =
                room.deviceType === 'SIM'
                    ? 'SIM'
                    : ['PS4', 'PS5'].includes(consoleType)
                        ? consoleType
                        : 'PS4';
            const cleanTarget = Math.max(0, Math.min(720, Number(targetMinutes) || 0));

            const newSession = await LoungeSession.create({
                tenantId,
                roomId: room._id,
                shiftId: activeShift._id,
                startTime: opDate,
                status: 'active',
                consoleType: cleanConsole,
                targetMinutes: cleanTarget,
                intervals: [
                    {
                        playMode: cleanMode,
                        startTime: opDate,
                        endTime: null
                    }
                ]
            });

            return {
                sessionId: String(newSession._id),
                roomId: String(room._id),
                warnings
            };
        }

        case 'SESSION_SWITCH_MODE': {
            const { roomId, newMode } = payload;
            if (!isValidObjectId(String(roomId))) {
                throw Object.assign(new Error('معرّف الغرفة غير صالح'), { statusCode: 400 });
            }
            if (!['single', 'multi'].includes(newMode)) {
                throw Object.assign(new Error('نمط اللعب غير صالح'), { statusCode: 400 });
            }

            const session = await LoungeSession.findOne({ tenantId, roomId, status: 'active' });
            if (!session) {
                throw Object.assign(new Error('لا توجد جلسة نشطة لتحويل النمط'), { statusCode: 404 });
            }
            if (session.consoleType === 'SIM') {
                throw Object.assign(new Error('محاكي القيادة لا يدعم التحويل بين فردي وMulti'), { statusCode: 400 });
            }

            const lastInterval = session.intervals[session.intervals.length - 1];
            if (lastInterval && lastInterval.playMode === newMode) {
                return { sessionId: String(session._id), unchanged: true, warnings };
            }

            const switchAt = clampEndAfterStart(lastInterval ? lastInterval.startTime : session.startTime, opDate);
            if (lastInterval && !lastInterval.endTime) {
                lastInterval.endTime = switchAt;
            }
            session.intervals.push({ playMode: newMode, startTime: switchAt, endTime: null });
            session.markModified('intervals');
            await session.save();

            return { sessionId: String(session._id), newMode, warnings };
        }

        case 'CHARGE_ADD': {
            const {
                roomId,
                description,
                price,
                type: chargeType = 'order',
                productId = null,
                qty = 1,
                clientChargeId = null
            } = payload;

            if (!isValidObjectId(String(roomId))) {
                throw Object.assign(new Error('معرّف الغرفة غير صالح'), { statusCode: 400 });
            }

            const numericQty = parseInt(qty, 10);
            if (!Number.isFinite(numericQty) || numericQty < 1 || numericQty > 100) {
                throw Object.assign(new Error('الكمية غير صالحة'), { statusCode: 400 });
            }

            const session = await LoungeSession.findOne({ tenantId, roomId, status: 'active' });
            if (!session) {
                throw Object.assign(new Error('الغرفة غير مشغولة لإضافة الطلب'), { statusCode: 404 });
            }

            let finalDescription = typeof description === 'string' ? description.trim() : '';
            let finalPrice = Number(price);
            let finalType = ['order', 'penalty'].includes(chargeType) ? chargeType : 'order';
            let cleanProductId = null;

            if (productId && isValidObjectId(String(productId))) {
                const stockResult = await deductProductStockForSync(String(productId), tenantId, numericQty);
                if (stockResult.warning) warnings.push(stockResult.warning);
                if (stockResult.product) {
                    cleanProductId = stockResult.product._id;
                    if (!finalDescription) finalDescription = stockResult.product.name;
                    // فرض سعر قاعدة البيانات لمنع التلاعب بالسعر من العميل
                    finalPrice = Number(stockResult.product.price);
                    finalType = stockResult.product.type || finalType;
                }
            }

            if (!finalDescription) {
                throw Object.assign(new Error('وصف الطلب مطلوب'), { statusCode: 400 });
            }
            if (!Number.isFinite(finalPrice) || finalPrice < 0 || finalPrice > 100000) {
                throw Object.assign(new Error('سعر الطلب غير صالح'), { statusCode: 400 });
            }

            const existing = session.charges.find(
                (c) =>
                    c.status === 'active' &&
                    c.description === finalDescription &&
                    Number(c.price) === round2(finalPrice) &&
                    c.type === finalType &&
                    String(c.productId || '') === String(cleanProductId || '')
            );

            if (existing) {
                existing.qty = (existing.qty || 1) + numericQty;
                if (clientChargeId && !existing.clientChargeId) {
                    existing.clientChargeId = String(clientChargeId);
                }
            } else {
                session.charges.push({
                    productId: cleanProductId,
                    clientChargeId: clientChargeId ? String(clientChargeId) : null,
                    description: finalDescription.slice(0, 120),
                    price: round2(finalPrice),
                    qty: numericQty,
                    type: finalType,
                    status: 'active',
                    createdAt: opDate
                });
            }

            session.markModified('charges');
            await session.save();

            return { sessionId: String(session._id), chargesCount: session.charges.length, warnings };
        }

        case 'CHARGE_REMOVE': {
            const { roomId, chargeId, description, price } = payload;
            if (!isValidObjectId(String(roomId))) {
                throw Object.assign(new Error('معرّف الغرفة غير صالح'), { statusCode: 400 });
            }

            const session = await LoungeSession.findOne({ tenantId, roomId, status: 'active' });
            if (!session) {
                throw Object.assign(new Error('الجلسة غير موجودة لحذف الطلب'), { statusCode: 404 });
            }

            let chargeIndex = session.charges.findIndex(
                (c) =>
                    String(c._id) === String(chargeId) ||
                    (c.clientChargeId && String(c.clientChargeId) === String(chargeId))
            );

            if (chargeIndex === -1 && typeof description === 'string' && description.trim()) {
                chargeIndex = session.charges.findIndex(
                    (c) =>
                        c.status === 'active' &&
                        c.description === description.trim() &&
                        Number(c.price) === round2(Number(price))
                );
            }

            if (chargeIndex === -1) {
                return { sessionId: String(session._id), alreadyRemoved: true, warnings };
            }

            const charge = session.charges[chargeIndex];
            if (charge.productId) {
                await restoreProductStockAtomic(charge.productId, tenantId, Number(charge.qty || 1));
            }

            session.charges.splice(chargeIndex, 1);
            session.markModified('charges');
            await session.save();

            return { sessionId: String(session._id), removed: true, warnings };
        }

        case 'SESSION_STOP': {
            const { roomId } = payload;
            if (!isValidObjectId(String(roomId))) {
                throw Object.assign(new Error('معرّف الغرفة غير صالح'), { statusCode: 400 });
            }

            const room = await LoungeRoom.findOne({ _id: roomId, tenantId });
            if (!room) {
                throw Object.assign(new Error('الغرفة غير موجودة'), { statusCode: 404 });
            }

            const candidate = await LoungeSession.findOne({ tenantId, roomId, status: 'active' });
            if (!candidate) {
                throw Object.assign(new Error('لا توجد جلسة نشطة لهذه الغرفة أو تم إغلاقها بالفعل'), { statusCode: 409 });
            }

            const endTime = clampEndAfterStart(candidate.startTime, opDate);

            const activeSession = await LoungeSession.findOneAndUpdate(
                { _id: candidate._id, tenantId, status: 'active' },
                { $set: { status: 'closed', endTime } },
                { new: true }
            );

            if (!activeSession) {
                throw Object.assign(new Error('تم إغلاق الجلسة بالفعل'), { statusCode: 409 });
            }

            const billing = calculateSessionBilling(activeSession, room, endTime);
            activeSession.timeCost = billing.timeCost;
            activeSession.ordersCost = billing.ordersCost;
            activeSession.totalPrice = billing.finalTotal;
            activeSession.markModified('intervals');
            await activeSession.save();

            const targetShiftId =
                activeSession.shiftId || (await LoungeShift.findOne({ tenantId, status: 'open' }))?._id;
            if (targetShiftId) {
                await incrementShiftTotals(targetShiftId, tenantId, {
                    timeSales: billing.timeCost,
                    ordersSales: billing.ordersCost,
                    totalSales: billing.finalTotal,
                    totalHoursBilled: billing.billedHours,
                    expectedCash: billing.finalTotal
                });
                const updatedShift = await LoungeShift.findOne({ _id: targetShiftId, tenantId });
                if (updatedShift && updatedShift.status === 'closed') {
                    updatedShift.difference = Number(
                        (Number(updatedShift.actualCash || 0) - Number(updatedShift.expectedCash || 0)).toFixed(2)
                    );
                    await updatedShift.save();
                }
            }

            return {
                sessionId: String(activeSession._id),
                total: billing.finalTotal,
                timeCost: billing.timeCost,
                ordersCost: billing.ordersCost,
                warnings
            };
        }

        case 'DIRECT_ORDER': {
            const { items } = payload;
            if (!Array.isArray(items) || items.length === 0) {
                throw Object.assign(new Error('سلة الكافيتريا فارغة'), { statusCode: 400 });
            }

            const activeShift = await LoungeShift.findOne({ tenantId, status: 'open' });
            if (!activeShift) {
                throw Object.assign(new Error('لا توجد وردية مفتوحة لترحيل مبيعات الكافيتريا'), { statusCode: 400 });
            }

            let totalAmount = 0;
            const normalizedItems = [];

            for (const item of items) {
                const qty = parseInt(item.qty ?? 1, 10);
                if (!Number.isFinite(qty) || qty < 1 || qty > 100) {
                    throw Object.assign(new Error('كمية الصنف في السلة غير صالحة'), { statusCode: 400 });
                }

                let finalName =
                    typeof item.name === 'string' && item.name.trim()
                        ? item.name.trim()
                        : typeof item.description === 'string'
                            ? item.description.trim()
                            : '';
                let finalPrice = Number(item.price);
                let cleanProductId = null;

                if (item.productId && isValidObjectId(String(item.productId))) {
                    const stockResult = await deductProductStockForSync(String(item.productId), tenantId, qty);
                    if (stockResult.warning) warnings.push(stockResult.warning);
                    if (stockResult.product) {
                        cleanProductId = stockResult.product._id;
                        if (!finalName) finalName = stockResult.product.name;
                        // فرض سعر قاعدة البيانات لمنع التلاعب بالسعر من العميل
                        finalPrice = Number(stockResult.product.price);
                    }
                }

                if (!finalName) {
                    throw Object.assign(new Error('اسم الصنف مطلوب'), { statusCode: 400 });
                }
                if (!Number.isFinite(finalPrice) || finalPrice < 0 || finalPrice > 100000) {
                    throw Object.assign(new Error('سعر الصنف غير صالح'), { statusCode: 400 });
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
                createdBy: userId || null
            });

            await incrementShiftTotals(activeShift._id, tenantId, {
                directCafeSales: totalAmount,
                totalSales: totalAmount,
                expectedCash: totalAmount
            });

            return {
                orderId: String(directOrder._id),
                total: totalAmount,
                warnings
            };
        }

        case 'REFUND_REQUEST': {
            const { roomId, voidType } = payload;
            if (!['time', 'all'].includes(voidType)) {
                throw Object.assign(new Error('نوع طلب المرتجع غير صالح'), { statusCode: 400 });
            }
            if (!isValidObjectId(String(roomId))) {
                throw Object.assign(new Error('معرّف الغرفة غير صالح'), { statusCode: 400 });
            }

            const candidate = await LoungeSession.findOne({
                tenantId,
                roomId,
                status: { $in: ['active', 'pending_void'] }
            });
            if (!candidate) {
                throw Object.assign(new Error('الغرفة غير مشغولة أو تم إغلاقها بالفعل'), { statusCode: 409 });
            }

            const endTime = clampEndAfterStart(candidate.startTime, opDate);
            const session = await LoungeSession.findOneAndUpdate(
                { _id: candidate._id, tenantId, status: { $in: ['active', 'pending_void'] } },
                { $set: { status: 'closed', endTime } },
                { new: true }
            );
            if (!session) {
                throw Object.assign(new Error('تمت معالجة هذه الجلسة بالفعل'), { statusCode: 409 });
            }

            const room = await LoungeRoom.findOne({ _id: roomId, tenantId });
            const targetShiftId =
                session.shiftId || (await LoungeShift.findOne({ tenantId, status: 'open' }))?._id;

            const billing = calculateSessionBilling(session, room, endTime);
            session.timeCost = billing.timeCost;
            session.ordersCost = billing.ordersCost;
            session.totalPrice = billing.finalTotal;
            session.markModified('intervals');
            await session.save();

            if (targetShiftId) {
                await incrementShiftTotals(targetShiftId, tenantId, {
                    timeSales: billing.timeCost,
                    ordersSales: billing.ordersCost,
                    totalSales: billing.finalTotal,
                    totalHoursBilled: billing.billedHours,
                    expectedCash: billing.finalTotal
                });
                const updatedShift = await LoungeShift.findOne({ _id: targetShiftId, tenantId });
                if (updatedShift && updatedShift.status === 'closed') {
                    updatedShift.difference = Number(
                        (Number(updatedShift.actualCash || 0) - Number(updatedShift.expectedCash || 0)).toFixed(2)
                    );
                    await updatedShift.save();
                }
            }

            const refund = await LoungeRefund.create({
                tenantId,
                shiftId: targetShiftId || null,
                sessionId: session._id,
                roomId,
                type: voidType,
                description:
                    voidType === 'time'
                        ? `إعفاء وتصفير وقت: ${room ? room.name : 'غرفة'} (${billing.totalActualMins} دقيقة)`
                        : `إلغاء كامل للغرفة: ${room ? room.name : 'غرفة'} (وقت: ${billing.timeCost} + طلبات: ${billing.ordersCost})`,
                amount: voidType === 'time' ? billing.timeCost : billing.finalTotal,
                timeAmount: billing.timeCost,
                ordersAmount: voidType === 'time' ? 0 : billing.ordersCost,
                billedHours: billing.billedHours,
                custodyHeld: Boolean(targetShiftId),
                status: 'pending',
                createdAt: endTime
            });

            return {
                refundId: String(refund._id),
                sessionId: String(session._id),
                warnings
            };
        }

        case 'SHIFT_CLOSE': {
            const { shiftId, actualCash = 0, notes = '' } = payload;
            const numericActual = Number(actualCash);
            if (!Number.isFinite(numericActual) || numericActual < 0 || numericActual > 10000000) {
                throw Object.assign(new Error('مبلغ الكاش الفعلي غير صالح'), { statusCode: 400 });
            }

            // لا يُسمح بتجاوز الغرف المفتوحة عبر طابور مزامنة الكاشير
            const activeRoomsCount = await LoungeSession.countDocuments({
                tenantId,
                status: 'active'
            });
            if (activeRoomsCount > 0) {
                throw Object.assign(
                    new Error(`لا يمكن تقفيل الوردية وهناك (${activeRoomsCount}) غرفة لا تزال شغالة`),
                    { statusCode: 409 }
                );
            }

            const filter =
                shiftId && isValidObjectId(String(shiftId))
                    ? { _id: shiftId, tenantId, status: 'open' }
                    : { tenantId, status: 'open' };

            const openShift = await LoungeShift.findOne(filter);
            if (!openShift) {
                throw Object.assign(new Error('لا توجد وردية صالة مفتوحة حالياً لإغلاقها'), { statusCode: 404 });
            }

            const closedAt = clampEndAfterStart(openShift.openedAt, opDate);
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
                throw Object.assign(new Error('تم تقفيل هذه الوردية بالفعل'), { statusCode: 409 });
            }

            return {
                shiftId: String(shift._id),
                shiftNumber: shift.shiftNumber,
                expectedCash: shift.expectedCash,
                actualCash: shift.actualCash,
                difference: shift.difference,
                warnings
            };
        }

        default:
            throw Object.assign(new Error(`نوع عملية المزامنة غير مدعوم: ${type}`), { statusCode: 400 });
    }
};

export const syncLoungeOfflineQueue = async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        if (!tenantId) {
            return res.status(400).json({ error: 'تعذر تحديد هوية المنشأة' });
        }

        const { operations } = req.body || {};
        if (!Array.isArray(operations)) {
            return res.status(400).json({ error: 'حقل operations يجب أن يكون مصفوفة' });
        }

        if (operations.length === 0) {
            return res.status(200).json({
                status: 'success',
                summary: { total: 0, applied: 0, duplicates: 0, failed: 0 },
                results: [],
                warnings: []
            });
        }

        if (operations.length > MAX_BATCH_OPS) {
            return res.status(400).json({
                error: `الحد الأقصى للدفعة الواحدة هو ${MAX_BATCH_OPS} عملية`
            });
        }

        const results = [];
        const allWarnings = [];
        let appliedCount = 0;
        let duplicateCount = 0;
        let failedCount = 0;

        for (const op of operations) {
            const clientOpId = typeof op?.clientOpId === 'string' ? op.clientOpId.trim().slice(0, 120) : '';
            const opType = typeof op?.type === 'string' ? op.type.trim() : '';

            if (!clientOpId || !opType) {
                failedCount++;
                results.push({
                    clientOpId: clientOpId || null,
                    type: opType || null,
                    status: 'failed',
                    retryable: false,
                    error: 'بيانات العملية ناقصة (clientOpId و type مطلوبان)'
                });
                continue;
            }

            const opDate = sanitizeClientDate(op.clientTimestamp);

            // حجز ذري مسبق (Insert-First Idempotency Lock) لمنع سباق التنفيذ المزدوج عند تعدد التبويبات
            let lockDoc = null;
            try {
                lockDoc = await LoungeSyncOp.create({
                    tenantId,
                    clientOpId,
                    opType,
                    status: 'processing',
                    clientTimestamp: opDate,
                    result: null
                });
            } catch (dupErr) {
                if (dupErr && dupErr.code === 11000) {
                    const existingOp = await LoungeSyncOp.findOne({ tenantId, clientOpId });
                    duplicateCount++;
                    results.push({
                        clientOpId,
                        type: opType,
                        status: 'duplicate',
                        result: existingOp?.result || null
                    });
                    continue;
                }
                throw dupErr;
            }

            try {
                const execResult = await executeSingleOp({
                    tenantId,
                    userId: req.user ? req.user._id : null,
                    op,
                    opDate
                });

                if (Array.isArray(execResult.warnings) && execResult.warnings.length > 0) {
                    allWarnings.push(...execResult.warnings);
                }

                await LoungeSyncOp.updateOne(
                    { _id: lockDoc._id },
                    {
                        $set: {
                            status: 'applied',
                            result: execResult,
                            processedAt: new Date()
                        }
                    }
                );

                appliedCount++;
                results.push({
                    clientOpId,
                    type: opType,
                    status: 'applied',
                    result: execResult
                });
            } catch (opErr) {
                if (lockDoc && lockDoc._id) {
                    await LoungeSyncOp.deleteOne({ _id: lockDoc._id, status: 'processing' }).catch(() => null);
                }
                const statusCode = opErr.statusCode || 500;
                const retryable = statusCode >= 500;
                failedCount++;
                if (statusCode >= 500) {
                    console.error(`syncLoungeOfflineQueue Op Error [${opType}/${clientOpId}]:`, opErr);
                }
                results.push({
                    clientOpId,
                    type: opType,
                    status: 'failed',
                    retryable,
                    error: opErr.message || 'فشل تنفيذ العملية أثناء المزامنة'
                });
            }
        }

        return res.status(200).json({
            status: 'success',
            summary: {
                total: operations.length,
                applied: appliedCount,
                duplicates: duplicateCount,
                failed: failedCount
            },
            results,
            warnings: allWarnings
        });
    } catch (error) {
        console.error('syncLoungeOfflineQueue Error:', error);
        return res.status(500).json({ error: 'حدث خطأ أثناء مزامنة العمليات الأوفلاين' });
    }
};
