// src/modules/riders/ridersRoutes.js
import express from 'express';
import { protect, requireSuperAdmin } from '../../middlewares/auth.js';
import { authRateLimiter, createRateLimiter } from '../../middlewares/security.js';
import { protectRider, protectRiderCustomer, optionalRiderCustomer, protectRiderMerchant } from './riderAuthMiddleware.js';
import { submitWhatsAppMapLocation } from '../webhook/whatsappGoBotService.js';

const riderOrderRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 120,
    keyPrefix: 'rider_orders',
    message: 'تم تجاوز الحد المسموح من الطلبات حالياً، يرجى المحاولة بعد قليل'
});
import {
    requestCustomerRegisterOtp,
    requestCustomerResetPinOtp,
    getCustomerOtpStatus,
    confirmCustomerResetPin,
    registerRiderCustomer,
    loginRiderCustomer,
    getRiderCustomerProfile,
    addCustomerAddress,
    deleteCustomerAddress,
    getCustomerOrders,
    cancelCustomerOrder,
    customerCreateDispute,
    customerRateRider,
    customerRateMerchant,
    publicGetMerchants,
    customerCreateMerchantOrder,
    customerSubmitPaymentProof,
    customerRespondProposal,
    loginRiderMerchant,
    getMerchantOrders,
    merchantOrderAction,
    merchantUpdateMenu,
    merchantToggleOpen,
    merchantUpdatePayment,
    merchantUpdateFcmToken,
    merchantRequestRider,
    adminCreateMerchant,
    adminUpdateMerchant,
    adminDeleteMerchant,
    adminRemindMerchantsOpen,
    adminBroadcastCustomerWhatsApp,
    adminTriggerSimulatedOrder,
    adminGetSimulatedOrderLogs,
    publicResolveMapLink,
    customerUpdateFcmToken,
    customerUpdateWebPush,
    publicGetVapidKey,
    adminBroadcastCustomerPush,
    publicEstimateFare,
    publicCreateOrder,
    publicTrackOrder,
    publicBoostOrder,
    registerRider,
    loginRider,
    getRiderProfile,
    uploadRiderDocuments,
    toggleRiderOnline,
    respondAvailabilityCheck,
    updateFcmToken,
    sendTestPush,
    getRiderWallet,
    addRiderExpense,
    deleteRiderExpense,
    riderCreateDispute,
    getAvailableOrders,
    getMyOrders,
    claimOrder,
    updateOrderStatus,
    riderArrivedAtPickup,
    riderReleaseMerchantDelay,
    riderRateCustomer,
    adminGetOverview,
    adminUpdateRiderStatus,
    adminGetRiderDocuments,
    adminUpdateCustomerStatus,
    adminResolveDispute,
    adminCreateOrder,
    adminCancelOrder,
    adminPurgeAllOrders,
    adminReleaseOrder,
    adminAssignOrder,
    adminResetPin,
    adminToggleBlockPhone,
    adminUpdateConfig,
    publicGetApprovedPlaces,
    publicLogPlaceSearch,
    publicSuggestPlace,
    adminGetPlacesIntel,
    adminUpdatePlaceStatus,
    publicTrackEvent,
    adminGetAnalytics,
    adminGetWhatsAppLogs,
    adminGetWhatsAppMedia,
    publicSubmitMerchantSurvey,
    adminGetMerchantSurveys
} from './ridersController.js';

const router = express.Router();

// مسارات حساب العميل والمحل (RiderCustomer + WhatsApp OTP)
router.post('/customer/register/request-otp', authRateLimiter, requestCustomerRegisterOtp);
router.post('/customer/reset-pin/request-otp', authRateLimiter, requestCustomerResetPinOtp);
router.get('/customer/otp/status/:sessionId', getCustomerOtpStatus);
router.post('/customer/reset-pin/confirm', authRateLimiter, confirmCustomerResetPin);
router.post('/customer/register', authRateLimiter, registerRiderCustomer);
router.post('/customer/login', authRateLimiter, loginRiderCustomer);
router.get('/customer/me', protectRiderCustomer, getRiderCustomerProfile);
router.patch('/customer/fcm-token', protectRiderCustomer, customerUpdateFcmToken);
router.patch('/customer/web-push', protectRiderCustomer, customerUpdateWebPush);
router.post('/customer/addresses', protectRiderCustomer, addCustomerAddress);
router.delete('/customer/addresses/:idx', protectRiderCustomer, deleteCustomerAddress);
router.get('/customer/orders', protectRiderCustomer, getCustomerOrders);
router.patch('/customer/orders/:orderId/cancel', protectRiderCustomer, cancelCustomerOrder);
router.post('/customer/orders/:orderId/cancel', protectRiderCustomer, cancelCustomerOrder);
router.post('/customer/disputes', protectRiderCustomer, customerCreateDispute);
router.post('/customer/orders/:orderId/rate', protectRiderCustomer, customerRateRider);
router.post('/customer/orders/:orderId/rate-merchant', protectRiderCustomer, customerRateMerchant);

// مسارات العميل والمحل العامة (التسعير + إرسال الطلب + المتابعة + الـ Boost)
router.post('/public/estimate', publicEstimateFare);
router.post('/public/orders', riderOrderRateLimiter, optionalRiderCustomer, publicCreateOrder);
router.post('/public/merchant-survey', riderOrderRateLimiter, publicSubmitMerchantSurvey);
router.get('/public/orders/:trackingToken', publicTrackOrder);
router.patch('/public/orders/:trackingToken/boost', publicBoostOrder);

// مسارات الطيّار العامة (تسجيل ودخول)
router.post('/register', authRateLimiter, registerRider);
router.post('/login', authRateLimiter, loginRider);

// مسارات الطيّار المحمية بـ JWT
router.get('/me', protectRider, getRiderProfile);
router.post('/me/documents', protectRider, uploadRiderDocuments);
router.patch('/me/online', protectRider, toggleRiderOnline);
router.post('/me/availability-check', protectRider, respondAvailabilityCheck);
router.patch('/me/fcm-token', protectRider, updateFcmToken);
router.post('/me/test-push', protectRider, sendTestPush);
router.get('/me/wallet', protectRider, getRiderWallet);
router.post('/me/expenses', protectRider, addRiderExpense);
router.delete('/me/expenses/:expenseId', protectRider, deleteRiderExpense);
router.post('/disputes', protectRider, riderCreateDispute);

router.get('/orders/available', protectRider, getAvailableOrders);
router.get('/orders/mine', protectRider, getMyOrders);
router.post('/orders/:orderId/claim', protectRider, claimOrder);
router.patch('/orders/:orderId/status', protectRider, updateOrderStatus);
router.patch('/orders/:orderId/arrived', protectRider, riderArrivedAtPickup);
router.patch('/orders/:orderId/merchant-delay', protectRider, riderReleaseMerchantDelay);
router.post('/orders/:orderId/rate-customer', protectRider, riderRateCustomer);

// مسارات دليل المطاعم والمحلات وشاشة المطعم
router.get('/public/merchants', publicGetMerchants);
router.get('/public/places', publicGetApprovedPlaces);
router.post('/public/places/search-log', publicLogPlaceSearch);
router.post('/public/places/suggest', riderOrderRateLimiter, publicSuggestPlace);
router.post('/public/resolve-map-link', riderOrderRateLimiter, publicResolveMapLink);
router.post('/public/track', riderOrderRateLimiter, publicTrackEvent);
router.post('/public/wa-location', riderOrderRateLimiter, submitWhatsAppMapLocation);
router.get('/public/vapid-key', publicGetVapidKey);
router.post('/customer/merchant-orders', riderOrderRateLimiter, protectRiderCustomer, customerCreateMerchantOrder);
router.patch('/customer/orders/:orderId/payment-proof', protectRiderCustomer, customerSubmitPaymentProof);
router.patch('/customer/orders/:orderId/respond-proposal', protectRiderCustomer, customerRespondProposal);
router.post('/merchant/login', authRateLimiter, loginRiderMerchant);
router.get('/merchant/orders', protectRiderMerchant, getMerchantOrders);
router.patch('/merchant/orders/:orderId/action', protectRiderMerchant, merchantOrderAction);
router.patch('/merchant/menu', protectRiderMerchant, merchantUpdateMenu);
router.patch('/merchant/toggle-open', protectRiderMerchant, merchantToggleOpen);
router.patch('/merchant/payment', protectRiderMerchant, merchantUpdatePayment);
router.patch('/merchant/fcm-token', protectRiderMerchant, merchantUpdateFcmToken);
router.post('/merchant/request-rider', protectRiderMerchant, merchantRequestRider);

// مسارات لوحة الإدارة والتوزيع (Super Admin)
router.get('/admin/overview', protect, requireSuperAdmin, adminGetOverview);
router.post('/admin/merchants', protect, requireSuperAdmin, adminCreateMerchant);
router.post('/admin/merchants/remind-open', protect, requireSuperAdmin, adminRemindMerchantsOpen);
router.post('/admin/broadcast-push', protect, requireSuperAdmin, adminBroadcastCustomerPush);
router.post('/admin/broadcast-whatsapp', protect, requireSuperAdmin, adminBroadcastCustomerWhatsApp);
router.post('/admin/simulated-order', protect, requireSuperAdmin, adminTriggerSimulatedOrder);
router.get('/admin/simulated-order-logs', protect, requireSuperAdmin, adminGetSimulatedOrderLogs);
router.patch('/admin/merchants/:merchantId', protect, requireSuperAdmin, adminUpdateMerchant);
router.delete('/admin/merchants/:merchantId', protect, requireSuperAdmin, adminDeleteMerchant);
router.patch('/admin/riders/:riderId/status', protect, requireSuperAdmin, adminUpdateRiderStatus);
router.get('/admin/riders/:riderId/documents', protect, requireSuperAdmin, adminGetRiderDocuments);
router.patch('/admin/customers/:customerId/status', protect, requireSuperAdmin, adminUpdateCustomerStatus);
router.patch('/admin/disputes/:disputeId/resolve', protect, requireSuperAdmin, adminResolveDispute);
router.post('/admin/orders', protect, requireSuperAdmin, adminCreateOrder);
router.patch('/admin/orders/:orderId/cancel', protect, requireSuperAdmin, adminCancelOrder);
router.delete('/admin/orders/purge', protect, requireSuperAdmin, adminPurgeAllOrders);
router.patch('/admin/orders/:orderId/release', protect, requireSuperAdmin, adminReleaseOrder);
router.patch('/admin/orders/:orderId/assign', protect, requireSuperAdmin, adminAssignOrder);
router.patch('/admin/reset-pin', protect, requireSuperAdmin, adminResetPin);
router.patch('/admin/block-phone', protect, requireSuperAdmin, adminToggleBlockPhone);
router.patch('/admin/config', protect, requireSuperAdmin, adminUpdateConfig);
router.get('/admin/places-intel', protect, requireSuperAdmin, adminGetPlacesIntel);
router.get('/admin/analytics', protect, requireSuperAdmin, adminGetAnalytics);
router.get('/admin/whatsapp-logs', protect, requireSuperAdmin, adminGetWhatsAppLogs);
router.get('/admin/whatsapp-media/:mediaId', protect, requireSuperAdmin, adminGetWhatsAppMedia);
router.get('/admin/merchant-surveys', protect, requireSuperAdmin, adminGetMerchantSurveys);
router.patch('/admin/places/:placeId/status', protect, requireSuperAdmin, adminUpdatePlaceStatus);

export default router;
