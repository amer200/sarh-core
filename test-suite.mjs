// test-suite.mjs
/**
 * ============================================================================
 * SARH Cloud Core - Automated QA & Resilience Test Suite
 * ============================================================================
 * يُنفذ كافة سيناريوهات الأمان، الفوترة، نقاط البيع، التجزئة، والعمولات تلقائياً.
 * التشغيل: node test-suite.mjs
 */

const BASE_URL = process.env.API_URL || 'http://localhost:5000/api/v1';

// تنسيقات الـ Terminal والألوان
const colors = {
    reset: '\x1b[0m',
    bold: '\x1b[1m',
    green: '\x1b[32m',
    red: '\x1b[31m',
    yellow: '\x1b[33m',
    cyan: '\x1b[36m',
    magenta: '\x1b[35m',
    gray: '\x1b[90m'
};

let passed = 0;
let failed = 0;
const timestamp = Date.now().toString().slice(-6);

function logHeader(title) {
    console.log(`\n${colors.bold}${colors.cyan}══════════════════════════════════════════════════════════════${colors.reset}`);
    console.log(`${colors.bold}${colors.yellow} ▶ ${title}${colors.reset}`);
    console.log(`${colors.bold}${colors.cyan}══════════════════════════════════════════════════════════════${colors.reset}`);
}

async function runTest(id, name, testFn) {
    try {
        await testFn();
        passed++;
        console.log(`  ${colors.green}✔ [${id}] PASS:${colors.reset} ${name}`);
    } catch (err) {
        failed++;
        console.log(`  ${colors.red}✖ [${id}] FAIL:${colors.reset} ${name}`);
        console.log(`    ${colors.gray}Reason: ${err.message}${colors.reset}`);
    }
}

function assert(condition, message) {
    if (!condition) throw new Error(message || 'Assertion failed');
}

// Global Context Memory for E2E Flow
const ctx = {
    adminToken: null,
    affiliateToken: null,
    affiliateCode: null,
    tenantToken: null,
    tenantId: null,
    tenantSubdomain: `test-corp-${timestamp}`,
    posProductId: null,
    activeShiftId: null,
    invoiceNumber: null,
    branchId: null,
    retailProductId: null,
    retailVariantId: null,
    retailBarcode: null,
    transferId: null,
    paymentProofId: null
};

async function request(path, options = {}) {
    const url = `${BASE_URL}${path}`;
    const headers = {
        'Content-Type': 'application/json',
        ...(options.token ? { 'Authorization': `Bearer ${options.token}` } : {}),
        ...(options.subdomain ? { 'x-tenant-subdomain': options.subdomain } : {}),
        ...options.headers
    };

    const res = await fetch(url, {
        method: options.method || 'GET',
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined
    });

    const data = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, data };
}

// ============================================================================
// MAIN TEST SUITE
// ============================================================================
async function run() {
    console.log(`\n${colors.bold}${colors.magenta}🚀 بدء فحص منصة صَرْح السحابية الشامل [SARH E2E QA TESTER]${colors.reset}`);
    console.log(`${colors.gray}Target Core URL: ${BASE_URL} | Test Subdomain: ${ctx.tenantSubdomain}${colors.reset}`);

    // ------------------------------------------------------------------------
    logHeader('1. مصادقة السوبر أدمن والمسوقين (Authentication & Roles)');
    // ------------------------------------------------------------------------
    await runTest('SEC-01', 'تسجيل دخول السوبر أدمن الرسمي والحصول على التوكن', async() => {
        const res = await request('/auth/login', {
            method: 'POST',
            body: { email: 'admin@sarh.cloud', password: 'AdminSecret2026!' }
        });
        assert(res.status === 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert(res.data.token, 'Token not returned');
        assert(res.data.data.role === 'SUPER_ADMIN', 'User is not SUPER_ADMIN');
        ctx.adminToken = res.data.token;
    });

    await runTest('AFF-01', 'تسجيل مسوق جديد وتوليد كود الإحالة الترويجي', async() => {
        const res = await request('/affiliates/register', {
            method: 'POST',
            body: {
                fullName: `مسوق صرح ${timestamp}`,
                email: `affiliate_${timestamp}@sarh.cloud`,
                password: 'Password123!',
                phone: `010${timestamp}99`
            }
        });
        assert(res.status === 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert(res.data.data.referralCode, 'Referral code not generated');
        ctx.affiliateCode = res.data.data.referralCode;
    });

    await runTest('AFF-02', 'تسجيل دخول المسوق واستخراج توكن لوحة العمولات', async() => {
        const res = await request('/auth/login', {
            method: 'POST',
            body: { email: `affiliate_${timestamp}@sarh.cloud`, password: 'Password123!' }
        });
        assert(res.status === 200, `Expected 200, got ${res.status}`);
        assert(res.data.data.role === 'AFFILIATE', 'Role must be AFFILIATE');
        ctx.affiliateToken = res.data.token;
    });

    // ------------------------------------------------------------------------
    logHeader('2. إنشاء منشأة وتجربة عزل البيانات (Tenant Provisioning)');
    // ------------------------------------------------------------------------
    await runTest('TEN-01', 'إنشاء منشأة جديدة وربطها بكود المسوق المحال', async() => {
        const res = await request('/tenants/register', {
            method: 'POST',
            body: {
                tenantName: `سلسلة مطاعم ${timestamp}`,
                subdomain: ctx.tenantSubdomain,
                name: 'المدير التنفيذي',
                email: `owner_${timestamp}@store.com`,
                password: 'StorePassword2026!',
                phone: `011${timestamp}00`,
                country: 'EG',
                activityType: 'pos',
                referralCode: ctx.affiliateCode
            }
        });
        assert(res.status === 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert(res.data.data.tenantId, 'TenantId not returned');
        ctx.tenantId = res.data.data.tenantId;
    });

    await runTest('TEN-02', 'تسجيل دخول مالك المنشأة واستلام صلاحيات الإدارة', async() => {
        const res = await request('/auth/login', {
            method: 'POST',
            body: { email: `owner_${timestamp}@store.com`, password: 'StorePassword2026!' }
        });
        assert(res.status === 200, `Expected 200, got ${res.status}`);
        assert(res.data.token, 'Token not received');
        ctx.tenantToken = res.data.token;
    });

    // ------------------------------------------------------------------------
    logHeader('3. فحص منظومة الاشتراكات والـ Grace Period (Subscription Engine)');
    // ------------------------------------------------------------------------
    await runTest('SUB-01', 'فحص حالة اشتراك الموديولات المبدئية (pos: trial, retail: inactive)', async() => {
        const res = await request('/subscriptions/status', {
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain
        });
        assert(res.status === 200, `Expected 200, got ${res.status}`);
        assert(res.data.data.pos.status === 'trial', 'POS module must be initialized in trial');
        assert(res.data.data.retail.status === 'inactive', 'Retail module must be inactive');
    });

    await runTest('SUB-02', 'بدء أسبوع تجربة مجانية لموديول التجزئة (Retail)', async() => {
        const res = await request('/subscriptions/start-trial', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: { appModule: 'retail' }
        });
        assert(res.status === 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert(res.data.data.status === 'trial', 'Retail status must become trial');
    });

    await runTest('SUB-03', 'منع إعادة أخذ تجربة مجانية لنفس الموديول مرة ثانية', async() => {
        const res = await request('/subscriptions/start-trial', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: { appModule: 'retail' }
        });
        assert(res.status === 400, `Expected 400 Bad Request, got ${res.status}`);
    });

    await runTest('SUB-04', 'رفع إشعار تحويل بنكي ومنح مهلة 24 ساعة سماح فورية (Grace Period)', async() => {
        const res = await request('/subscriptions/proof', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: {
                appModule: 'pos',
                senderPhoneOrName: '01012345678 - InstaPay',
                amount: 650,
                paymentMethod: 'instapay',
                screenshotUrl: 'https://placehold.co/600x800/png?text=InstaPay+Receipt',
                notes: 'سداد باقة الكاشير السنوية'
            }
        });
        assert(res.status === 201, `Expected 201, got ${res.status}`);
        assert(res.data.data._id, 'PaymentProof ID missing');
        ctx.paymentProofId = res.data.data._id;

        // التحقق من تفعيل الـ Grace Period
        const statusRes = await request('/subscriptions/status', {
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain
        });
        assert(statusRes.data.data.pos.status === 'pending_approval', 'Status must be pending_approval');
        assert(statusRes.data.data.pos.isBlocked === false, 'Tenant must NOT be blocked during grace');
    });

    await runTest('SUB-05', 'لوحة الأدمن: جلب الإشعارات المعلقة واعتماد التفعيل لمدة سنة', async() => {
        const pendingRes = await request('/subscriptions/admin/pending', { token: ctx.adminToken });
        assert(pendingRes.status === 200, `Expected 200, got ${pendingRes.status}`);
        const exists = pendingRes.data.data.some(p => p._id === ctx.paymentProofId);
        assert(exists, 'Submitted proof must exist in admin pending list');

        // اعتماد التفعيل
        const approveRes = await request('/subscriptions/admin/approve', {
            method: 'POST',
            token: ctx.adminToken,
            body: { proofId: ctx.paymentProofId, durationMonths: 12 }
        });
        assert(approveRes.status === 200, `Expected 200, got ${approveRes.status}`);

        // التحقق من تحول حالة المتجر إلى Active
        const subRes = await request('/subscriptions/status', {
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain
        });
        assert(subRes.data.data.pos.status === 'active', 'POS module must become active after approval');
        assert(subRes.data.data.pos.plan === 'yearly', 'Plan must be yearly');
    });

    await runTest('SUB-06', 'اختبار تجميد المنشأة إدارياً وغلق منافذ البيع فوراً (Kill-Switch)', async() => {
        const freezeRes = await request(`/admin/tenants/${ctx.tenantId}/subscription`, {
            method: 'PATCH',
            token: ctx.adminToken,
            body: { action: 'freeze' }
        });
        assert(freezeRes.status === 200, 'Freeze action failed');

        // محاولة استدعاء الكاشير ويجب أن يُحظر برمز 403
        const posCheck = await request('/pos/products', {
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain
        });
        assert(posCheck.status === 403, `Expected 403 Forbidden for frozen tenant, got ${posCheck.status}`);
        assert(posCheck.data.code === 'SUBSCRIPTION_EXPIRED', 'Error code must be SUBSCRIPTION_EXPIRED');

        // إعادة تفعيل المنشأة لمواصلة باقي الاختبارات
        await request(`/admin/tenants/${ctx.tenantId}/subscription`, {
            method: 'PATCH',
            token: ctx.adminToken,
            body: { action: 'activate_manual', plan: 'monthly' }
        });
    });

    // ------------------------------------------------------------------------
    logHeader('4. نقاط البيع والشيفتات والفوترة الضريبية (SARH POS & ZATCA)');
    // ------------------------------------------------------------------------
    await runTest('POS-01', 'منع البيع بدون فتح وردية كاشير (Shift Lock)', async() => {
        const res = await request('/pos/orders', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: { items: [{ productId: '659c25f778a5b28d01111111', quantity: 1 }] }
        });
        assert(res.status === 400, `Expected 400 Bad Request, got ${res.status}`);
    });

    await runTest('POS-02', 'فتح وردية كاشير جديدة وتثبيت عهدة البداية', async() => {
        const res = await request('/pos/shifts/open', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: { cashierName: 'كاشير التجربة الآلية', openingCash: 500 }
        });
        assert(res.status === 201, `Expected 201, got ${res.status}`);
        assert(res.data.data.shiftNumber, 'Shift number missing');
        assert(res.data.data.status === 'open', 'Shift status must be open');
        ctx.activeShiftId = res.data.data._id;
    });

    await runTest('POS-03', 'إضافة صنف تجريبي للمخزن برصيد محدد', async() => {
        const res = await request('/pos/products', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: {
                name: 'وجبة صرح كومبو فاخرة',
                barcode: `BAR-${timestamp}`,
                category: 'وجبات',
                costPrice: 80,
                sellingPrice: 150,
                stockQuantity: 10,
                taxRate: 0.14
            }
        });
        assert(res.status === 201, `Expected 201, got ${res.status}`);
        ctx.posProductId = res.data.data._id;
    });

    await runTest('POS-04', 'إنشاء فاتورة بيع وخصم المخزون والتحقق من QR الفاتورة الضريبية', async() => {
        const res = await request('/pos/orders', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: {
                items: [{ productId: ctx.posProductId, quantity: 2 }],
                paymentMethod: 'cash',
                paidAmount: 342
            }
        });
        assert(res.status === 201, `Expected 201, got ${res.status}`);
        assert(res.data.data.zatcaQr, 'ZATCA QR code missing from response');
        assert(res.data.data.invoiceNumber, 'Invoice number missing');
        ctx.invoiceNumber = res.data.data.invoiceNumber;

        // التحقق من خصم المخزن (كان 10 - 2 = 8)
        const prodRes = await request('/pos/products', {
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain
        });
        const product = prodRes.data.data.find(p => p._id === ctx.posProductId);
        assert(product.stockQuantity === 8, `Expected stock 8, got ${product.stockQuantity}`);
    });

    await runTest('POS-05', 'منع البيع بالسالب عند تجاوز رصيد المخزن', async() => {
        const res = await request('/pos/orders', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: {
                items: [{ productId: ctx.posProductId, quantity: 50 }],
                paymentMethod: 'cash'
            }
        });
        assert(res.status === 400, `Expected 400, got ${res.status}`);
    });

    await runTest('POS-06', 'تسجيل سحب مصروف نثري من الدرج أثناء الوردية', async() => {
        const res = await request('/pos/shifts/expense', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: { amount: 50, reason: 'شراء أدوات نظافة ومطبوعات' }
        });
        assert(res.status === 200, `Expected 200, got ${res.status}`);
        assert(res.data.data.expenses.length > 0, 'Expense record not found in shift');
    });

    await runTest('POS-07', 'معالجة مرتجع منتج وإصدار إشعار دائن (Credit Note)', async() => {
        const res = await request('/pos/orders/return', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: {
                originalInvoiceNumber: ctx.invoiceNumber,
                returnItems: [{ productId: ctx.posProductId, quantity: 1 }],
                reason: 'رغبة العميل في الاستبدال'
            }
        });
        assert(res.status === 201, `Expected 201, got ${res.status}`);
        assert(res.data.data.creditNoteNumber, 'Credit note number missing');
        assert(res.data.data.zatcaQr, 'Credit note ZATCA QR missing');

        // التأكد من استرجاع القطعة للمخزن لتصبح 9
        const prodRes = await request('/pos/products', {
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain
        });
        const product = prodRes.data.data.find(p => p._id === ctx.posProductId);
        assert(product.stockQuantity === 9, `Expected stock 9 after return, got ${product.stockQuantity}`);
    });

    await runTest('POS-08', 'إغلاق وردية الكاشير وجرد النقدية وتوليد الـ Z-Report', async() => {
        const res = await request('/pos/shifts/close', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: {
                shiftId: ctx.activeShiftId,
                actualCash: 621,
                notes: 'جرد سليم ومطابق للمبيعات'
            }
        });
        assert(res.status === 200, `Expected 200, got ${res.status}`);
        assert(res.data.data.financialSummary, 'Financial summary missing in Z-Report');
        assert(res.data.data.shiftDetails.totalOrdersCount >= 1, 'Orders count must be tracked');
    });

    // ------------------------------------------------------------------------
    logHeader('5. منظومة التجزئة والملابس والفروع (Retail Multi-Branch)');
    // ------------------------------------------------------------------------
    await runTest('RTL-01', 'إنشاء فرع تجزئة إضافي ومستودع فرعي', async() => {
        const res = await request('/retail/branches', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: {
                name: 'فرع التجمع الخامس',
                code: `BR-${timestamp.slice(-4)}`,
                address: 'شارع التسعين',
                phone: '01000000000',
                isMain: false
            }
        });
        assert(res.status === 201, `Expected 201, got ${res.status}`);
        ctx.branchId = res.data.data._id;
    });

    await runTest('RTL-02', 'توليد مصفوفة ملابس بالمقاسات والألوان والـ Barcode تلقائياً', async() => {
        const res = await request('/retail/products/matrix', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: {
                name: 'قميص أكسفورد صرح الرسمي',
                category: 'ملابس رجالي',
                brand: 'SARH',
                description: 'قطن 100%',
                price: 450,
                costPrice: 220,
                initialStockPerVariant: 15,
                sizes: ['M', 'L'],
                colors: ['أبيض', 'كحلي']
            }
        });
        assert(res.status === 201, `Expected 201, got ${res.status}`);
        assert(res.data.data.variants.length === 4, 'Must generate 4 variants (2 sizes x 2 colors)');
        ctx.retailProductId = res.data.data._id;
        ctx.retailVariantId = res.data.data.variants[0]._id;
        ctx.retailBarcode = res.data.data.variants[0].barcode;
    });

    await runTest('RTL-03', 'إصدار إذن نقل بضاعة بين المستودع الرئيسي والفرع (Transfer Dispatch)', async() => {
        const branchesRes = await request('/retail/branches', { token: ctx.tenantToken, subdomain: ctx.tenantSubdomain });
        const mainBranch = branchesRes.data.data.find(b => b.isMain) || branchesRes.data.data[0];

        const res = await request('/retail/transfers/dispatch', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: {
                fromBranchId: mainBranch._id,
                toBranchId: ctx.branchId,
                items: [{
                    productId: ctx.retailProductId,
                    variantId: ctx.retailVariantId,
                    productName: 'قميص أكسفورد',
                    sku: 'SRH-SKU-TEST',
                    barcode: ctx.retailBarcode,
                    quantitySent: 5
                }],
                notes: 'شحنة تزويد فروع الأسبوع'
            }
        });
        assert(res.status === 201, `Expected 201, got ${res.status}`);
        assert(res.data.data.status === 'in_transit', 'Transfer must be in_transit');
        ctx.transferId = res.data.data._id;
    });

    await runTest('RTL-04', 'تأكيد استلام الشحنة في الفرع المستلم وتحديث المخزون', async() => {
        const res = await request('/retail/transfers/receive', {
            method: 'POST',
            token: ctx.tenantToken,
            subdomain: ctx.tenantSubdomain,
            body: { transferId: ctx.transferId }
        });
        assert(res.status === 200, `Expected 200, got ${res.status}`);
        assert(res.data.data.status === 'completed', 'Transfer status must be completed');
    });

    // ------------------------------------------------------------------------
    logHeader('6. أرباح المسوقين والسحب المالي (Affiliate Wallet & Payout)');
    // ------------------------------------------------------------------------
    await runTest('AFF-03', 'فحص محفظة المسوق والتحقق من حظر سحب رصيد أكبر من المتاح', async() => {
        const dashRes = await request('/affiliates/dashboard', { token: ctx.affiliateToken });
        assert(dashRes.status === 200, `Expected 200, got ${dashRes.status}`);

        // محاولة سحب مبلغ خيالي
        const payoutRes = await request('/affiliates/payout', {
            method: 'POST',
            token: ctx.affiliateToken,
            body: { amount: 999999, method: 'vodafone_cash', payoutDetails: '01011112222' }
        });
        assert(payoutRes.status === 400, `Expected 400 Insufficient funds, got ${payoutRes.status}`);
    });

    // ========================================================================
    // FINAL SUMMARY
    // ========================================================================
    console.log(`\n${colors.bold}${colors.cyan}══════════════════════════════════════════════════════════════${colors.reset}`);
    console.log(`${colors.bold}📊 النتيجة النهائية لاختبارات الجودة (QA Test Report)${colors.reset}`);
    console.log(`${colors.cyan}══════════════════════════════════════════════════════════════${colors.reset}`);
    console.log(`  إجمالي الاختبارات المنفذة: ${colors.bold}${passed + failed}${colors.reset}`);
    console.log(`  ${colors.green}✔ الناجحة:${colors.reset} ${colors.bold}${passed}${colors.reset}`);
    console.log(`  ${colors.red}✖ الفاشلة:${colors.reset} ${colors.bold}${failed}${colors.reset}`);

    if (failed === 0) {
        console.log(`\n${colors.bold}${colors.green}🎉 مبروك يا عامر! النظام اجتاز 100% من سيناريوهات الأمان والبيزنس والفوترة بنجاح تام!${colors.reset}\n`);
    } else {
        console.log(`\n${colors.bold}${colors.red}⚠️ توجد بعض الاختبارات تحتاج مراجعة كما هو موضح بالأعلى.${colors.reset}\n`);
    }
}

run();