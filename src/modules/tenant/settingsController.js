// src/modules/tenant/settingsController.js
import Tenant from '../../models/Tenant.js';

// جلب إعدادات الصالة الحالية
export const getTenantSettings = async (req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        if (!tenantId) return res.status(400).json({ error: 'تعذر تحديد المنشأة' });

        const tenant = await Tenant.findById(tenantId);
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        res.status(200).json({
            status: 'success',
            data: {
                name: tenant.name || '',
                subdomain: tenant.subdomain,
                country: tenant.country || 'EG',
                currency: tenant.currency || 'ج.م',
                taxRate: tenant.taxRate !== undefined ? tenant.taxRate : 0,
                vatNumber: tenant.vatNumber || '',
                commercialRegister: tenant.commercialRegister || '',
                phone: tenant.phone || '',
                address: tenant.address || '',
                instapayAddress: tenant.instapayAddress || '',
                receiptFooter: tenant.receiptFooter || 'شكراً لزيارتكم — نرحب بكم دائماً',
                logoUrl: tenant.logoUrl || ''
            }
        });
    } catch (error) {
        console.error('getTenantSettings Error:', error);
        res.status(500).json({ error: 'فشل في جلب إعدادات المنشأة' });
    }
};

// تحديث إعدادات الصالة وبيانات الفاتورة الحرارية
export const updateTenantSettings = async (req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        if (!tenantId) return res.status(400).json({ error: 'تعذر تحديد المنشأة' });

        const {
            name,
            country,
            currency,
            taxRate,
            vatNumber,
            commercialRegister,
            phone,
            address,
            instapayAddress,
            receiptFooter,
            logoUrl
        } = req.body || {};

        if (taxRate !== undefined) {
            const numericTax = Number(taxRate);
            if (!Number.isFinite(numericTax) || numericTax < 0 || numericTax > 100) {
                return res.status(400).json({ error: 'نسبة الضريبة يجب أن تكون بين 0 و 100' });
            }
        }

        const updatedTenant = await Tenant.findByIdAndUpdate(
            tenantId,
            {
                ...(typeof name === 'string' && name.trim() ? { name: name.trim().slice(0, 100) } : {}),
                ...(typeof country === 'string' && country.trim() ? { country: country.trim().slice(0, 5) } : {}),
                ...(typeof currency === 'string' && currency.trim() ? { currency: currency.trim().slice(0, 10) } : {}),
                ...(taxRate !== undefined ? { taxRate: Number(taxRate) } : {}),
                ...(typeof vatNumber === 'string' ? { vatNumber: vatNumber.trim().slice(0, 30) } : {}),
                ...(typeof commercialRegister === 'string' ? { commercialRegister: commercialRegister.trim().slice(0, 40) } : {}),
                ...(typeof phone === 'string' ? { phone: phone.trim().slice(0, 30) } : {}),
                ...(typeof address === 'string' ? { address: address.trim().slice(0, 200) } : {}),
                ...(typeof instapayAddress === 'string' ? { instapayAddress: instapayAddress.trim().slice(0, 100) } : {}),
                ...(typeof receiptFooter === 'string' ? { receiptFooter: receiptFooter.trim().slice(0, 200) } : {}),
                ...(typeof logoUrl === 'string' ? { logoUrl: logoUrl.trim().slice(0, 500) } : {})
            },
            { new: true }
        );

        if (!updatedTenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        res.status(200).json({
            status: 'success',
            message: 'تم تحديث بيانات الصالة بنجاح',
            data: updatedTenant
        });
    } catch (error) {
        console.error('updateTenantSettings Error:', error);
        res.status(500).json({ error: 'فشل في تحديث الإعدادات' });
    }
};
