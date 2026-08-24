// src/modules/pos/posRoutes.js
import express from 'express';
import { protect } from '../../middlewares/auth.js';
import { resolveTenant } from '../../middlewares/tenantIsolation.js';
import { createProduct, getProducts, updateStock } from './productController.js';
import { openShift, getCurrentShift, addExpense, closeShift } from './shiftController.js';
import {
    createSaleOrder,
    getSalesOrders,
    getPosAnalytics,
    getInvoiceForReturn,
    processReturnOrder
} from './posController.js';
import { getTenantSettings, updateTenantSettings } from './settingsController.js'; // ✅ استيراد متحكم الإعدادات

const router = express.Router();

router.use(protect);
router.use(resolveTenant);

// مسارات المنتجات والمخزون
router.post('/products', createProduct);
router.get('/products', getProducts);
router.patch('/products/stock', updateStock);

// مسارات الشيفتات
router.post('/shifts/open', openShift);
router.get('/shifts/current', getCurrentShift);
router.post('/shifts/expense', addExpense);
router.post('/shifts/close', closeShift);

// مسارات الفواتير والتقارير
router.post('/orders', createSaleOrder);
router.get('/orders', getSalesOrders);
router.get('/analytics', getPosAnalytics);

// مسارات إعدادات المنشأة وتخصيص الفاتورة
router.get('/settings', getTenantSettings);
router.patch('/settings', updateTenantSettings);

router.get('/orders/invoice/:invoiceNumber', getInvoiceForReturn);
router.post('/orders/return', processReturnOrder);

export default router;