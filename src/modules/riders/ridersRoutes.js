// src/modules/riders/ridersRoutes.js
import express from 'express';
import { protect, requireSuperAdmin } from '../../middlewares/auth.js';
import { authRateLimiter } from '../../middlewares/security.js';
import { protectRider } from './riderAuthMiddleware.js';
import {
    publicEstimateFare,
    publicCreateOrder,
    publicTrackOrder,
    publicBoostOrder,
    registerRider,
    loginRider,
    getRiderProfile,
    toggleRiderOnline,
    updateFcmToken,
    getAvailableOrders,
    getMyOrders,
    claimOrder,
    updateOrderStatus,
    adminGetOverview,
    adminUpdateRiderStatus,
    adminCreateOrder,
    adminCancelOrder,
    adminToggleBlockPhone,
    adminUpdateConfig
} from './ridersController.js';

const router = express.Router();

// مسارات العميل والمحل العامة (التسعير + إرسال الطلب + المتابعة + الـ Boost)
router.post('/public/estimate', publicEstimateFare);
router.post('/public/orders', authRateLimiter, publicCreateOrder);
router.get('/public/orders/:trackingToken', publicTrackOrder);
router.patch('/public/orders/:trackingToken/boost', publicBoostOrder);

// مسارات الطيّار العامة (تسجيل ودخول)
router.post('/register', authRateLimiter, registerRider);
router.post('/login', authRateLimiter, loginRider);

// مسارات الطيّار المحمية بـ JWT
router.get('/me', protectRider, getRiderProfile);
router.patch('/me/online', protectRider, toggleRiderOnline);
router.patch('/me/fcm-token', protectRider, updateFcmToken);

router.get('/orders/available', protectRider, getAvailableOrders);
router.get('/orders/mine', protectRider, getMyOrders);
router.post('/orders/:orderId/claim', protectRider, claimOrder);
router.patch('/orders/:orderId/status', protectRider, updateOrderStatus);

// مسارات لوحة الإدارة والتوزيع (Super Admin)
router.get('/admin/overview', protect, requireSuperAdmin, adminGetOverview);
router.patch('/admin/riders/:riderId/status', protect, requireSuperAdmin, adminUpdateRiderStatus);
router.post('/admin/orders', protect, requireSuperAdmin, adminCreateOrder);
router.patch('/admin/orders/:orderId/cancel', protect, requireSuperAdmin, adminCancelOrder);
router.patch('/admin/block-phone', protect, requireSuperAdmin, adminToggleBlockPhone);
router.patch('/admin/config', protect, requireSuperAdmin, adminUpdateConfig);

export default router;
