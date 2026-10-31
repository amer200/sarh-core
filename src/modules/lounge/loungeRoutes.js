// src/modules/lounge/loungeRoutes.js
import express from 'express';
import {
    openLoungeShift,
    getCurrentLoungeShift,
    closeLoungeShift,
    getRoomsWithActiveSessions,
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
    forceReleaseRoom
} from './loungeController.js';
import { protect } from '../../middlewares/auth.js';

const router = express.Router();
router.use(protect);

// الغرف
router.get('/rooms', getRoomsWithActiveSessions);
router.post('/rooms', saveLoungeRoom);
router.delete('/rooms/:id', deleteLoungeRoom);
router.post('/toggle-room', toggleRoomSession);
router.post('/switch-mode', switchSessionMode);
router.post('/charges', addChargeToSession);
router.get('/rooms/:roomId/charges', getSessionCharges);
router.delete('/charges/:roomId/:chargeId', removeChargeFromSession);
router.post('/force-release', forceReleaseRoom);

// الورديات والتقارير
router.post('/shifts/open', openLoungeShift);
router.get('/shifts/current', getCurrentLoungeShift);
router.post('/shifts/close', closeLoungeShift);
router.get('/shifts/history', getLoungeShiftsHistory);

// المنيو والمخزن
router.get('/products', getLoungeProducts);
router.post('/products', saveLoungeProduct);
router.delete('/products/:id', deleteLoungeProduct);
router.post('/direct-order', createCafeDirectOrder);

// المرتجعات
router.post('/refunds/request', requestLoungeRefund);
router.get('/refunds/pending', getPendingLoungeRefunds);
router.post('/refunds/process', processLoungeRefund);

// مسارات إدارة أمان الـ PIN
router.post('/verify-pin', verifyLoungePin);
router.patch('/update-pin', updateLoungePin);

export default router;