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
    processLoungeRefund
} from './loungeController.js';
import { protect } from '../../middlewares/auth.js';

const router = express.Router();
router.use(protect);

// ورديات الصالة
router.post('/shifts/open', openLoungeShift);
router.get('/shifts/current', getCurrentLoungeShift);
router.post('/shifts/close', closeLoungeShift);

// الغرف والجلسات
router.get('/rooms', getRoomsWithActiveSessions);
router.post('/toggle-room', toggleRoomSession);
router.post('/switch-mode', switchSessionMode);
router.post('/charges', addChargeToSession);
router.get('/rooms/:roomId/charges', getSessionCharges);

// منيو ومخزن الكافيتريا
router.get('/products', getLoungeProducts);
router.post('/products', saveLoungeProduct);
router.delete('/products/:id', deleteLoungeProduct);
router.post('/direct-order', createCafeDirectOrder);

// المرتجعات
router.post('/refunds/request', requestLoungeRefund);
router.get('/refunds/pending', getPendingLoungeRefunds);
router.post('/refunds/process', processLoungeRefund);

export default router;