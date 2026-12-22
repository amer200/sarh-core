// src/modules/lounge/qrController.js
import crypto from 'crypto';
import Tenant from '../../models/Tenant.js';
import LoungeRoom from './models/LoungeRoom.js';
import LoungeProduct from './models/LoungeProduct.js';
import LoungeSession from './models/LoungeSession.js';
import QrRequest from './models/QrRequest.js';

const QR_COOLDOWN_MS = 60 * 1000;
const qrRateMap = new Map();

function checkQrCooldown(key) {
    const now = Date.now();
    const last = qrRateMap.get(key) || 0;
    if (now - last < QR_COOLDOWN_MS) {
        return Math.ceil((QR_COOLDOWN_MS - (now - last)) / 1000);
    }
    qrRateMap.set(key, now);
    return 0;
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
                .select('_id startTime')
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

        const waitSecs = checkQrCooldown(`${qrToken}:${ip}`);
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
        }).select('_id').lean();

        if (!activeSession) {
            return res.status(403).json({
                error: 'الغرفة غير مفتوحة حالياً — اطلب من الكاشير فتح الجلسة أولاً'
            });
        }

        const { type, items = [], message = '' } = req.body || {};
        const validTypes = ['order', 'waiter', 'bill', 'controller', 'message'];
        if (!validTypes.includes(type)) {
            return res.status(400).json({ error: 'نوع الطلب غير صالح' });
        }

        const cleanMsg = String(message || '').trim().slice(0, 200);
        let validatedItems = [];

        if (type === 'order') {
            if (!Array.isArray(items) || items.length === 0) {
                return res.status(400).json({ error: 'يرجى اختيار صنف واحد على الأقل من المنيو' });
            }
            const productIds = items.map((i) => i.productId).filter(Boolean);
            const dbProducts = await LoungeProduct.find({
                _id: { $in: productIds },
                tenantId: tenant._id,
                isActive: true
            }).lean();
            const productMap = new Map(dbProducts.map((p) => [String(p._id), p]));

            for (const item of items) {
                const prod = productMap.get(String(item.productId));
                const qty = Math.min(Math.max(Number(item.qty) || 1, 1), 20);
                if (prod) {
                    validatedItems.push({
                        productId: prod._id,
                        name: prod.name,
                        price: prod.price,
                        qty
                    });
                }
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
            sessionId: activeSession._id,
            type,
            items: validatedItems,
            message: cleanMsg,
            status: 'pending'
        });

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
            const session = await LoungeSession.findOne({
                tenantId,
                roomId: qrReq.roomId,
                status: 'active'
            });

            if (session) {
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
                    addedCost += item.price * item.qty;

                    if (item.productId) {
                        await LoungeProduct.updateOne(
                            { _id: item.productId, tenantId, isCountable: true, stock: { $gte: item.qty } },
                            { $inc: { stock: -item.qty } }
                        ).catch(() => {});
                    }
                }
                session.ordersCost = (session.ordersCost || 0) + addedCost;
                session.totalPrice = (session.timeCost || 0) + session.ordersCost;
                await session.save();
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
