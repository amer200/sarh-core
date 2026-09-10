// src/utils/zatcaTlv.js

/**
 * دالة مساعدة لتحويل قيمة الحقل إلى صيغة Tag-Length-Value بتنسيق بايت (Buffer)
 * Tag: رقم الحقل (1 بايت)
 * Length: طول القيمة بعد تشفير UTF-8 (1 بايت)
 * Value: نص القيمة (UTF-8 Bytes)
 */
const toTLV = (tag, value) => {
    const tagBuffer = Buffer.from([tag]);
    const valueBuffer = Buffer.from(String(value || ''), 'utf-8');
    const lengthBuffer = Buffer.from([valueBuffer.length]);
    return Buffer.concat([tagBuffer, lengthBuffer, valueBuffer]);
};

/**
 * توليد الـ Base64 TLV String المتوافق تماماً مع قارئ ZATCA
 */
// داخل src/utils/zatcaTlv.js
export const generateZatcaTlvBase64 = ({
    sellerName,
    vatNumber,
    invoiceTimestamp,
    totalAmount,
    taxAmount
}) => {
    // تنسيق YYYY-MM-DDTHH:MM:SSZ بدون ميلي ثانية
    const formattedDate = new Date(invoiceTimestamp).toISOString().split('.')[0] + 'Z';

    const tlv1 = toTLV(1, sellerName);
    const tlv2 = toTLV(2, vatNumber);
    const tlv3 = toTLV(3, formattedDate);
    const tlv4 = toTLV(4, Number(totalAmount).toFixed(2));
    const tlv5 = toTLV(5, Number(taxAmount).toFixed(2));

    const completeTlvBuffer = Buffer.concat([tlv1, tlv2, tlv3, tlv4, tlv5]);
    return completeTlvBuffer.toString('base64');
};