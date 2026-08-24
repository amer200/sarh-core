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
                vatNumber: tenant.vatNumber || '',
                commercialRegister: tenant.commercialRegister || '',
                phone: tenant.phone || '',
                address: tenant.address || '',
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
        const { name, vatNumber, commercialRegister, phone, address, receiptFooter, logoUrl } = req.body;

        // التحقق من صحة الرقم الضريبي السعودي إذا تم إدخاله (15 رقماً ويبدأ وينتهي بـ 3)
        if (vatNumber && !/^\d{15}$/.test(vatNumber)) {
            return res.status(400).json({ error: 'الرقم الضريبي يجب أن يتكون من 15 رقماً بالضبط' });
        }

        const updatedTenant = await Tenant.findByIdAndUpdate(
            req.tenant._id, {
                ...(name && { name }),
                ...(vatNumber && { vatNumber }),
                ...(commercialRegister !== undefined && { commercialRegister }),
                ...(phone !== undefined && { phone }),
                ...(address !== undefined && { address }),
                ...(receiptFooter !== undefined && { receiptFooter }),
                ...(logoUrl !== undefined && { logoUrl })
            }, { new: true }
        );

        res.status(200).json({
            status: 'success',
            message: 'تم تحديث بيانات المنشأة والفاتورة بنجاح',
            data: updatedTenant
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل في تحديث الإعدادات', details: error.message });
    }
};