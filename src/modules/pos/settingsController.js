// src/modules/pos/settingsController.js
import Tenant from '../../models/Tenant.js';

// جلب إعدادات المنشأة الحالية
export const getTenantSettings = async(req, res) => {
    try {
        const tenant = await Tenant.findById(req.tenant._id);
        res.status(200).json({
            status: 'success',
            data: {
                name: tenant.name || '',
                subdomain: tenant.subdomain,
                country: tenant.country || 'EG',
                currency: tenant.currency || 'ج.م',
                taxRate: tenant.taxRate !== undefined ? tenant.taxRate : 14,
                vatNumber: tenant.vatNumber || '',
                commercialRegister: tenant.commercialRegister || '',
                phone: tenant.phone || '',
                address: tenant.address || '',
                instapayAddress: tenant.instapayAddress || '',
                receiptFooter: tenant.receiptFooter || 'شكراً لزيارتكم - تم الإصدار إلكترونياً',
                logoUrl: tenant.logoUrl || ''
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل في جلب إعدادات المنشأة', details: error.message });
    }
};

// تحديث إعدادات المنشأة وبيانات الفاتورة
export const updateTenantSettings = async(req, res) => {
    try {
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
        } = req.body;

        if (vatNumber && country === 'SA' && !/^\d{15}$/.test(vatNumber)) {
            return res.status(400).json({ error: 'الرقم الضريبي السعودي يجب أن يتكون من 15 رقماً' });
        }

        const updatedTenant = await Tenant.findByIdAndUpdate(
            req.tenant._id, {
                ...(name && { name }),
                ...(country && { country }),
                ...(currency && { currency }),
                ...(taxRate !== undefined && { taxRate: Number(taxRate) }),
                ...(vatNumber !== undefined && { vatNumber }),
                ...(commercialRegister !== undefined && { commercialRegister }),
                ...(phone !== undefined && { phone }),
                ...(address !== undefined && { address }),
                ...(instapayAddress !== undefined && { instapayAddress }),
                ...(receiptFooter !== undefined && { receiptFooter }),
                ...(logoUrl !== undefined && { logoUrl })
            }, { new: true }
        );

        res.status(200).json({
            status: 'success',
            message: 'تم تحديث بيانات المنشأة والعملة والضريبة بنجاح',
            data: updatedTenant
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل في تحديث الإعدادات', details: error.message });
    }
};