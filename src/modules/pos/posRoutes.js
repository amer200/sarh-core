// src/modules/pos/posRoutes.js
import express from 'express';
import { protect } from '../../middlewares/auth.js';
import { createProduct, getProducts, updateStock } from './productController.js';
import { openShift, getCurrentShift, addExpense, closeShift } from './shiftController.js';
import {
    createSaleOrder,
    getSalesOrders,
    getPosAnalytics,
    getInvoiceForReturn,
    processReturnOrder,
    settlePendingOrder,
    getKitchenOrders,
    updateKitchenOrderStatus,
    getRestaurantTables, // ⬅️ استيراد دوال الطاولات
    saveRestaurantTable,
    deleteRestaurantTable
} from './posController.js';
import { getTenantSettings, updateTenantSettings } from './settingsController.js';

const router = express.Router();

router.use(protect);

// مسارات المنتجات والمخزون
router.post('/products', createProduct);
router.get('/products', getProducts);
router.patch('/products/stock', updateStock);

// مسارات الشيفتات
router.post('/shifts/open', openShift);
router.get('/shifts/current', getCurrentShift);
router.post('/shifts/expense', addExpense);
router.post('/shifts/close', closeShift);

// مسارات الفواتير والتحصيل والتقارير
router.post('/orders', createSaleOrder);
router.post('/orders/settle', settlePendingOrder);
router.get('/orders', getSalesOrders);
router.get('/analytics', getPosAnalytics);

// مسارات شاشة المطبخ (KDS)
router.get('/kitchen/orders', getKitchenOrders);
router.patch('/kitchen/orders/:orderId/status', updateKitchenOrderStatus);

// مسارات إدارة وتخصيص الطاولات الحية (Floor & Tables)
router.get('/tables', getRestaurantTables);
router.post('/tables', saveRestaurantTable);
router.delete('/tables/:id', deleteRestaurantTable);

// مسارات إعدادات المنشأة وتخصيص الفاتورة
router.get('/settings', getTenantSettings);
router.patch('/settings', updateTenantSettings);

router.get('/orders/invoice/:invoiceNumber', getInvoiceForReturn);
router.post('/orders/return', processReturnOrder);

export default router;