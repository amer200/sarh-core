// src/modules/lounge/qrController.js
import crypto from 'crypto';
import Tenant from '../../models/Tenant.js';
import LoungeRoom from './models/LoungeRoom.js';
import LoungeProduct from './models/LoungeProduct.js';
import LoungeSession from './models/LoungeSession.js';
import LoungeShift from './models/LoungeShift.js';
import QrRequest from './models/QrRequest.js';
import {
    deductProductStockAtomic,
    restoreProductStockAtomic,
    round2
} from './loungeController.js';

const QR_COOLDOWN_MS = 60 * 1000;
const qrRateMap = new Map();

function getQrCooldownRemaining(key) {
    const now = Date.now();
    const last = qrRateMap.get(key) || 0;
    if (now - last < QR_COOLDOWN_MS) {
        return Math.ceil((QR_COOLDOWN_MS - (now - last)) / 1000);
    }
    return 0;
}

function markQrCooldown(key) {
    qrRateMap.set(key, Date.now());
}

export const getPublicRoomMenu = async (req, res) => {
    try {
        const subdomain = String(req.params.subdomain || '').toLowerCase().trim();
        const qrToken = String(req.params.qrToken || '').trim();

        const tenant = await Tenant.findOne({ subdomain, isActive: true })
            .select('_id name subdomain currency')
            .lean();
        if (!tenant) {
            return res.status(404).json({ error: 'الصالة غير موجودة' });
        }

        const room = await LoungeRoom.findOne({ tenantId: tenant._id, qrToken, isActive: true })
            .select('_id name category icon billingMode')
            .lean();
        if (!room) {
            return res.status(404).json({ error: 'كود الغرفة غير صالح' });
        }

        const [activeSession, products] = await Promise.all([
            LoungeSession.findOne({ tenantId: tenant._id, roomId: room._id, status: 'active' })
                .select('_id startTime sessionPin')
                .lean(),
            LoungeProduct.find({ tenantId: tenant._id, isActive: true, type: 'order' })
                .select('_id name price isCountable stock')
                .sort({ name: 1 })
                .lean()
        ]);

        return res.status(200).json({
            status: 'success',
            data: {
                tenant,
                room,
                hasActiveSession: Boolean(activeSession),
                activeSessionId: activeSession ? String(activeSession._id) : null,
                requiresSessionPin: Boolean(activeSession && activeSession.sessionPin),
                canOrderWithoutSession: room.billingMode === 'orders_only',
                products: products.filter((p) => !p.isCountable || p.stock > 0)
            }
        });
    } catch (error) {
        console.error('getPublicRoomMenu error:', error);
        return res.status(500).json({ error: 'تعذر تحميل المنيو حالياً' });
    }
};

export const createPublicQrRequest = async (req, res) => {
    try {
        const subdomain = String(req.params.subdomain || '').toLowerCase().trim();
        const qrToken = String(req.params.qrToken || '').trim();
        const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
        const rateKey = `${qrToken}:${ip}`;

        const waitSecs = getQrCooldownRemaining(rateKey);
        if (waitSecs > 0) {
            return res.status(429).json({
                error: `تم إرسال طلبك بالفعل — يمكنك إرسال طلب جديد بعد ${waitSecs} ثانية`
            });
        }

        const tenant = await Tenant.findOne({ subdomain, isActive: true }).select('_id name').lean();
        if (!tenant) {
            return res.status(404).json({ error: 'الصالة غير موجودة' });
        }

        const room = await LoungeRoom.findOne({ tenantId: tenant._id, qrToken, isActive: true }).lean();
        if (!room) {
            return res.status(404).json({ error: 'كود الغرفة غير صالح' });
        }

        const activeSession = await LoungeSession.findOne({
            tenantId: tenant._id,
            roomId: room._id,
            status: 'active'
        }).select('_id sessionPin').lean();

        const isOrdersOnlyTable = room.billingMode === 'orders_only';
        if (!activeSession && !isOrdersOnlyTable) {
            return res.status(403).json({
                error: 'الغرفة غير مفتوحة حالياً — اطلب من الكاشير فتح الجلسة أولاً'
            });
        }

        if (activeSession && activeSession.sessionPin) {
            const providedPin = String(req.body?.sessionPin || '').trim();
            if (providedPin !== String(activeSession.sessionPin)) {
                return res.status(403).json({
                    error: 'كود الجلسة غير صحيح — اسأل الكاشير عن كود الـ 3 أرقام للغرفة',
                    code: 'INVALID_SESSION_PIN'
                });
            }
        }

        const hasPending = await QrRequest.exists({
            tenantId: tenant._id,
            roomId: room._id,
            status: 'pending'
        });
        if (hasPending) {
            return res.status(429).json({
                error: 'يوجد طلب قيد المراجعة بالفعل لهذه الغرفة — انتظر رد الكاشير'
            });
        }

        const { type, items = [], message = '' } = req.body || {};
        const validTypes = ['order', 'waiter', 'bill', 'controller', 'message'];
        if (!validTypes.includes(type)) {
            return res.status(400).json({ error: 'نوع الطلب غير صالح' });
        }

        if (isOrdersOnlyTable && type === 'controller') {
            return res.status(400).json({ error: 'طلب الدراع الإضافي مخصص لغرف اللعب فقط' });
        }

        const cleanMsg = String(message || '').trim().slice(0, 200);
        let validatedItems = [];

        if (type === 'order') {
            if (!Array.isArray(items) || items.length === 0) {
                return res.status(400).json({ error: 'يرجى اختيار صنف واحد على الأقل من المنيو' });
            }

            // تجميع الكميات حسب الصنف لمنع التحايل بتكرار نفس productId
            const qtyByProductId = new Map();
            for (const item of items) {
                const pid = String(item?.productId || '').trim();
                if (!pid) continue;
                const rawQty = Math.floor(Number(item?.qty) || 1);
                if (rawQty < 1) continue;
                qtyByProductId.set(pid, Math.min((qtyByProductId.get(pid) || 0) + rawQty, 20));
            }

            const productIds = Array.from(qtyByProductId.keys());
            if (productIds.length === 0) {
                return res.status(400).json({ error: 'يرجى اختيار صنف واحد على الأقل من المنيو' });
            }

            const dbProducts = await LoungeProduct.find({
                _id: { $in: productIds },
                tenantId: tenant._id,
                isActive: true,
                type: 'order'
            }).lean();
            const productMap = new Map(dbProducts.map((p) => [String(p._id), p]));

            for (const [pid, qty] of qtyByProductId.entries()) {
                const prod = productMap.get(pid);
                if (!prod) continue;
                if (prod.isCountable && Number(prod.stock || 0) < qty) {
                    return res.status(400).json({
                        error: `الكمية المطلوبة من (${prod.name}) غير متاحة حالياً — المتاح في التلاجة: ${Math.max(0, Number(prod.stock || 0))}`
                    });
                }
                validatedItems.push({
                    productId: prod._id,
                    name: prod.name,
                    price: prod.price,
                    qty
                });
            }
            if (validatedItems.length === 0) {
                return res.status(400).json({ error: 'الأصناف المختارة غير متاحة حالياً' });
            }
        } else if (type === 'message' && !cleanMsg) {
            return res.status(400).json({ error: 'يرجى كتابة رسالتك للكاشير' });
        }

        const created = await QrRequest.create({
            tenantId: tenant._id,
            roomId: room._id,
            roomName: room.name,
            sessionId: activeSession ? activeSession._id : null,
            type,
            items: validatedItems,
            message: cleanMsg,
            status: 'pending'
        });

        markQrCooldown(rateKey);

        return res.status(201).json({
            status: 'success',
            data: { id: created._id, status: created.status }
        });
    } catch (error) {
        console.error('createPublicQrRequest error:', error);
        return res.status(500).json({ error: 'تعذر إرسال الطلب حالياً' });
    }
};

export const getPublicQrRequestStatus = async (req, res) => {
    try {
        const doc = await QrRequest.findById(req.params.requestId).select('status handledAt').lean();
        if (!doc) {
            return res.status(404).json({ error: 'الطلب غير موجود' });
        }
        return res.status(200).json({ status: 'success', data: doc });
    } catch {
        return res.status(404).json({ error: 'الطلب غير موجود' });
    }
};

export const ensureRoomQrToken = async (req, res) => {
    try {
        const tenantId = req.tenantId || req.user?.tenantId;
        const room = await LoungeRoom.findOne({ _id: req.params.roomId, tenantId });
        if (!room) {
            return res.status(404).json({ error: 'الغرفة غير موجودة' });
        }
        if (!room.qrToken) {
            room.qrToken = crypto.randomBytes(8).toString('hex');
            await room.save();
        }
        return res.status(200).json({
            status: 'success',
            data: { roomId: room._id, roomName: room.name, qrToken: room.qrToken }
        });
    } catch (error) {
        console.error('ensureRoomQrToken error:', error);
        return res.status(500).json({ error: 'تعذر توليد كود الـ QR' });
    }
};

export const getPendingQrRequests = async (req, res) => {
    try {
        const tenantId = req.tenantId || req.user?.tenantId;
        const requests = await QrRequest.find({ tenantId, status: 'pending' })
            .sort({ createdAt: 1 })
            .limit(30)
            .lean();
        return res.status(200).json({ status: 'success', count: requests.length, data: requests });
    } catch (error) {
        console.error('getPendingQrRequests error:', error);
        return res.status(500).json({ error: 'تعذر جلب طلبات الـ QR' });
    }
};

export const respondToQrRequest = async (req, res) => {
    try {
        const tenantId = req.tenantId || req.user?.tenantId;
        const { action } = req.body || {};
        if (!['accept', 'reject'].includes(action)) {
            return res.status(400).json({ error: 'الإجراء يجب أن يكون accept أو reject' });
        }

        const qrReq = await QrRequest.findOne({ _id: req.params.id, tenantId, status: 'pending' });
        if (!qrReq) {
            return res.status(404).json({ error: 'الطلب غير موجود أو تم التعامل معه بالفعل' });
        }

        if (action === 'accept' && qrReq.type === 'order' && qrReq.items.length > 0) {
            let session = await LoungeSession.findOne({
                tenantId,
                roomId: qrReq.roomId,
                status: 'active'
            });
            let createdAutoSession = false;

            if (!session) {
                const room = await LoungeRoom.findOne({
                    _id: qrReq.roomId,
                    tenantId,
                    isActive: true
                }).lean();

                if (!room || room.billingMode !== 'orders_only') {
                    return res.status(409).json({
                        error: 'الغرفة غير مفتوحة حالياً — افتح الجلسة أولاً أو ارفض الطلب'
                    });
                }

                const activeShift = await LoungeShift.findOne({ tenantId, status: 'open' }).lean();
                if (!activeShift) {
                    return res.status(400).json({
                        error: 'يجب فتح وردية صالة أولاً قبل قبول طلبات الترابيزات'
                    });
                }

                const now = new Date();
                session = await LoungeSession.create({
                    tenantId,
                    roomId: room._id,
                    shiftId: activeShift._id,
                    startTime: now,
                    status: 'active',
                    consoleType: 'PS4',
                    targetMinutes: 0,
                    intervals: [{
                        playMode: 'single',
                        startTime: now,
                        endTime: null
                    }],
                    charges: [],
                    timeCost: 0,
                    ordersCost: 0,
                    totalPrice: 0
                });
                createdAutoSession = true;
                qrReq.sessionId = session._id;
            }

            // خصم ذري صارم للمخزون مع Rollback كامل لو أي صنف نفد قبل التسجيل في الفاتورة
            const deductedItems = [];
            try {
                for (const item of qrReq.items) {
                    if (item.productId) {
                        const stockResult = await deductProductStockAtomic(item.productId, tenantId, item.qty);
                        if (stockResult.error) {
                            for (const d of deductedItems) {
                                await restoreProductStockAtomic(d.productId, tenantId, d.qty);
                            }
                            if (createdAutoSession) {
                                await LoungeSession.deleteOne({ _id: session._id }).catch(() => {});
                            }
                            return res.status(409).json({ error: stockResult.error });
                        }
                        if (stockResult.deducted) {
                            deductedItems.push({ productId: item.productId, qty: item.qty });
                        }
                    }
                }

                let addedCost = 0;
                for (const item of qrReq.items) {
                    session.charges.push({
                        productId: item.productId || null,
                        description: item.name,
                        price: item.price,
                        qty: item.qty,
                        type: 'order',
                        status: 'active'
                    });
                    addedCost += Number(item.price) * Number(item.qty || 1);
                }

                session.ordersCost = round2((session.ordersCost || 0) + addedCost);
                session.totalPrice = round2((session.timeCost || 0) + session.ordersCost);
                await session.save();
            } catch (err) {
                for (const d of deductedItems) {
                    await restoreProductStockAtomic(d.productId, tenantId, d.qty).catch(() => {});
                }
                if (createdAutoSession) {
                    await LoungeSession.deleteOne({ _id: session._id }).catch(() => {});
                }
                throw err;
            }
        }

        qrReq.status = action === 'accept' ? 'accepted' : 'rejected';
        qrReq.handledBy = req.user._id;
        qrReq.handledAt = new Date();
        await qrReq.save();

        return res.status(200).json({ status: 'success', data: qrReq });
    } catch (error) {
        console.error('respondToQrRequest error:', error);
        return res.status(500).json({ error: 'تعذر تحديث حالة الطلب' });
    }
};
