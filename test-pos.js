const axios = require('axios');

// 1. الإعدادات
const API_BASE_URL = 'http://localhost:5000/api/v1/pos';
const TENANT_SUBDOMAIN = 'test1';
const TENANT_TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6IjZhOWMzYzFkNGJiMjdlYTM3ZTE5NGJmNyIsInJvbGUiOiJURU5BTlRfT1dORVIiLCJpYXQiOjE3ODg2Mjk0NzgsImV4cCI6MTc4OTIzNDI3OH0.IzrCGG7GK0f_UWMJx9HRFvyKR_V4yME2tkb3dmD56XM';
const PRODUCT_ID = '6a9c59257977ca43cb67dd41'; // تأكد أن المخزون = 1 قبل التشغيل
const api = axios.create({
    baseURL: API_BASE_URL,
    headers: {
        'Authorization': 'Bearer ' + TENANT_TOKEN,
        'Content-Type': 'application/json',
        'x-tenant-subdomain': TENANT_SUBDOMAIN
    }
});

// جلب رصيد المخزون الفعلي (stockQuantity)
async function getProductStock(productId) {
    try {
        const res = await api.get('/products');
        const products = (res.data && res.data.data) ? res.data.data : (res.data || []);
        const item = Array.isArray(products) ?
            products.find(function(p) { return String(p._id || p.id) === String(productId); }) :
            null;

        return item ? item.stockQuantity : null;
    } catch (err) {
        const errMsg = (err.response && err.response.data && err.response.data.error) || err.message;
        console.error('تعذر جلب رصيد المنتج:', errMsg);
        return null;
    }
}

// فحص الوردية الحالية أو فتح وردية تجريبية بمسار سليم
async function ensureShiftIsOpen() {
    try {
        const res = await api.get('/shifts/current');
        const shiftData = res.data && (res.data.data || res.data.shift);
        if (shiftData) {
            console.log('✅ يوجد وردية مفتوحة بالفعل [Shift ID: ' + (shiftData._id || shiftData.id) + ']');
            return shiftData._id || shiftData.id;
        }
    } catch (err) {
        // إذا كان الخطأ 404 صادر من منطق الوردية، نفتح وردية جديدة
        console.log('⚠️ جاري فتح وردية تجريبية برصيد افتتاحي 100...');
        try {
            const openRes = await api.post('/shifts/open', { openingBalance: 100 });
            const newShift = openRes.data && (openRes.data.data || openRes.data.shift);
            const shiftId = newShift ? (newShift._id || newShift.id) : null;
            console.log('✅ تم فتح الوردية بنجاح [Shift ID: ' + shiftId + ']');
            return shiftId;
        } catch (openErr) {
            const errMsg = (openErr.response && openErr.response.data && openErr.response.data.error) || openErr.message;
            console.error('❌ فشل فتح الوردية:', errMsg);
            return null;
        }
    }
    return null;
}

// 1. اختبار حالة السباق (Race Condition)
async function testRaceCondition(shiftId) {
    console.log('\n--- 1. بدء اختبار حالة السباق (Race Condition) ---');

    const initialStock = await getProductStock(PRODUCT_ID);
    console.log('رصيد المنتج قبل البدء في قاعدة البيانات:', initialStock);

    if (initialStock === null) {
        console.error('❌ لم يتم العثور على المنتج بالمعرف المحدد!');
        return null;
    }

    const payload = {
        shiftId: shiftId,
        items: [{
            product: PRODUCT_ID,
            productId: PRODUCT_ID,
            name: 'ice spansh late',
            quantity: 1,
            price: 25,
            unitPrice: 25,
            subtotal: 25,
            tax: 3.75,
            total: 28.75
        }],
        subtotal: 25,
        taxAmount: 3.75,
        grandTotal: 28.75,
        paymentMethod: 'CASH',
        paidAmount: 28.75
    };

    console.log('جاري إرسال عمليتي بيع متزامنتين في نفس اللحظة لنفس المنتج...');

    const [req1, req2] = await Promise.allSettled([
        api.post('/orders', payload),
        api.post('/orders', payload)
    ]);

    function inspect(res, index) {
        if (res.status === 'fulfilled') {
            console.log('طلب (' + index + '): نجح بنجاح [Status: ' + res.value.status + ']');
            return { ok: true, data: res.value.data };
        } else {
            const status = (res.reason && res.reason.response && res.reason.response.status) || 'ERR';
            const msg = (res.reason && res.reason.response && res.reason.response.data && (res.reason.response.data.error || res.reason.response.data.message)) || (res.reason && res.reason.message) || 'Unknown Error';
            console.log('طلب (' + index + '): رُفض [Status: ' + status + '] - السبب: "' + msg + '"');
            return { ok: false, msg: msg };
        }
    }

    const r1 = inspect(req1, 1);
    const r2 = inspect(req2, 2);

    const successOrders = [r1, r2].filter(function(r) { return r.ok; });
    const failedOrders = [r1, r2].filter(function(r) { return !r.ok; });

    console.log('\nالعمليات الناجحة: ' + successOrders.length + ' | المرفوضة: ' + failedOrders.length);

    // فحص المخزون الفعلي بعد العمليات
    const finalStock = await getProductStock(PRODUCT_ID);
    console.log('رصيد المخزون الفعلي بعد العمليات (stockQuantity):', finalStock);

    if (successOrders.length === 1 && finalStock === 0) {
        console.log('✅ المعمارية محمية تماماً ضد الـ Race Condition (تمت عملية واحدة ورصيد المخزون = 0).');
    } else if (successOrders.length === 2 || (finalStock !== null && finalStock < 0)) {
        console.error('❌ خلل تزامن: تم بيع حبتين أو الرصيد أصبح سالباً (Overselling)! قاعدة البيانات تحتاج عملية ذرية أو Transaction.');
    }

    return (successOrders[0] && successOrders[0].data) || null;
}

// 2. فحص الفاتورة وحسابات الضريبة (ZATCA Math)
function testInvoiceVAT(orderResponse) {
    console.log('\n--- 2. فحص الفاتورة ومطابقة حسابات الزكاة (ZATCA) ---');

    if (!orderResponse) {
        console.log('⚠️ تم تخطي الفحص لعدم وجود فاتورة ناجحة.');
        return;
    }

    const invoice = orderResponse.data || orderResponse.order || orderResponse;
    const subtotal = Number(invoice.subtotal || invoice.totalBeforeTax || 0);
    const tax = Number(invoice.tax || invoice.taxAmount || 0);
    const total = Number(invoice.total || invoice.grandTotal || 0);

    console.log('المبلغ الخاضع للضريبة:', subtotal);
    console.log('قيمة ضريبة القيمة المضافة (15%):', tax);
    console.log('إجمالي الفاتورة النهائي:', total);

    const expectedTax = Math.round((subtotal * 0.15 + Number.EPSILON) * 100) / 100;
    const expectedTotal = Math.round((subtotal + expectedTax + Number.EPSILON) * 100) / 100;

    if (Math.abs(tax - expectedTax) < 0.01 && Math.abs(total - expectedTotal) < 0.01) {
        console.log('✅ الحسابات الضريبية للفاتورة دقيقة 100% ومطابقة لمعايير الزكاة.');
    } else {
        console.error('❌ خطأ في التقريب: المحسوب ضريبة ' + expectedTax + ' وإجمالي ' + expectedTotal);
    }

    if (invoice.qrCode || invoice.zatcaQr || invoice.qr) {
        console.log('✅ تم توليد شفرة الـ QR (TLV Base64) بنجاح.');
    } else {
        console.warn('⚠️ تنبيه: الفاتورة لا تحتوي على حقل شفرة QR.');
    }
}

// تشغيل الفحص التسلسلي
(async function() {
    const shiftId = await ensureShiftIsOpen();
    if (shiftId) {
        const successfulOrder = await testRaceCondition(shiftId);
        testInvoiceVAT(successfulOrder);
    }
})();