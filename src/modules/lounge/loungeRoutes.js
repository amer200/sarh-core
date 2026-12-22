// src/modules/lounge/loungeRoutes.js
import express from 'express';
import {
    openLoungeShift,
    getCurrentLoungeShift,
    closeLoungeShift,
    getRoomsWithActiveSessions,
    startRoomSession,
    stopRoomSession,
    toggleRoomSession,
    switchSessionMode,
    addChargeToSession,
    getSessionCharges,
    getLoungeProducts,
    saveLoungeProduct,
    deleteLoungeProduct,
    createCafeDirectOrder,
    requestLoungeRefund,
    getPendingLoungeRefunds,
    processLoungeRefund,
    saveLoungeRoom,
    deleteLoungeRoom,
    removeChargeFromSession,
    getLoungeShiftsHistory,
    verifyLoungePin,
    updateLoungePin,
    resetLoungePin,
    forceReleaseRoom,
    getLoungeStaff,
    createLoungeStaff,
    updateLoungeStaff,
    deleteLoungeStaff
} from './loungeController.js';
import { syncLoungeOfflineQueue } from './loungeSyncController.js';
import {
    getPublicRoomMenu,
    createPublicQrRequest,
    getPublicQrRequestStatus,
    ensureRoomQrToken,
    getPendingQrRequests,
    respondToQrRequest
} from './qrController.js';
import { protect, requireLoungeManager } from '../../middlewares/auth.js';
import { pinRateLimiter } from '../../middlewares/security.js';

const router = express.Router();

// مسارات QR العامة للعميل داخل الغرفة/الترابيزة (بدون تسجيل دخول — محمية بـ qrToken + جلسة مفتوحة + Rate Limit)
router.get('/public/menu/:subdomain/:qrToken', getPublicRoomMenu);
router.post('/public/request/:subdomain/:qrToken', createPublicQrRequest);
router.get('/public/request-status/:requestId', getPublicQrRequestStatus);

router.use(protect);

// مسارات QR للكاشير (توليد الكود + استقبال الطلبات المعلّقة + قبول/رفض)
router.post('/rooms/:roomId/qr-token', ensureRoomQrToken);
router.get('/qr-requests/pending', getPendingQrRequests);
router.patch('/qr-requests/:id/respond', respondToQrRequest);

// الغرف (عمليات الكاشير اليومية)
router.get('/rooms', getRoomsWithActiveSessions);
router.post('/sessions/start', startRoomSession);
router.post('/sessions/stop', stopRoomSession);
router.post('/toggle-room', toggleRoomSession); // متوافق مع الإصدارات السابقة
router.post('/switch-mode', switchSessionMode);
router.post('/charges', addChargeToSession);
router.get('/rooms/:roomId/charges', getSessionCharges);
router.delete('/charges/:roomId/:chargeId', removeChargeFromSession);

// الغرف (عمليات المدير المحمية بـ PIN)
router.post('/rooms', requireLoungeManager, saveLoungeRoom);
router.delete('/rooms/:id', requireLoungeManager, deleteLoungeRoom);
router.post('/force-release', requireLoungeManager, forceReleaseRoom);

// الورديات والتقارير
router.post('/shifts/open', openLoungeShift);
router.get('/shifts/current', getCurrentLoungeShift);
router.post('/shifts/close', closeLoungeShift);
router.get('/shifts/history', requireLoungeManager, getLoungeShiftsHistory);

// المنيو والمخزن
router.get('/products', getLoungeProducts);
router.post('/direct-order', createCafeDirectOrder);
router.post('/products', requireLoungeManager, saveLoungeProduct);
router.delete('/products/:id', requireLoungeManager, deleteLoungeProduct);

// المرتجعات
router.post('/refunds/request', requestLoungeRefund);
router.get('/refunds/pending', getPendingLoungeRefunds);
router.post('/refunds/process', requireLoungeManager, processLoungeRefund);

// مسارات أمان الـ PIN (التحقق، التحديث، الاستعادة بكلمة مرور الحساب)
router.post('/verify-pin', pinRateLimiter, verifyLoungePin);
router.patch('/update-pin', requireLoungeManager, updateLoungePin);
router.post('/reset-pin', pinRateLimiter, resetLoungePin);

// إدارة حسابات الكاشيرية (محمية بـ PIN المدير)
router.get('/staff', requireLoungeManager, getLoungeStaff);
router.post('/staff', requireLoungeManager, createLoungeStaff);
router.patch('/staff/:id', requireLoungeManager, updateLoungeStaff);
router.delete('/staff/:id', requireLoungeManager, deleteLoungeStaff);

// مزامنة عمليات وضع الأوفلاين (Idempotent FIFO Batch Sync)
router.post('/sync', syncLoungeOfflineQueue);

export default router;

