// src/utils/phone.js
const ARABIC_DIGITS = {
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
    '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
    '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9'
};

export function normalizePhone(rawPhone, country = 'EG') {
    if (typeof rawPhone !== 'string') return '';
    let digits = rawPhone
        .replace(/[٠-٩۰-۹]/g, (d) => ARABIC_DIGITS[d] || d)
        .replace(/\D/g, '');

    if (digits.startsWith('00')) {
        digits = digits.slice(2);
    }

    if ((country || 'EG').toUpperCase() === 'EG') {
        if (digits.length === 11 && digits.startsWith('01')) {
            return `20${digits.slice(1)}`;
        }
        if (digits.length === 10 && digits.startsWith('1')) {
            return `20${digits}`;
        }
        if (digits.length === 13 && digits.startsWith('2001')) {
            return `20${digits.slice(3)}`;
        }
    }

    return digits;
}

export function isValidPhone(normalizedPhone, country = 'EG') {
    if (!normalizedPhone) return false;
    if ((country || 'EG').toUpperCase() === 'EG') {
        return /^201[0125]\d{8}$/.test(normalizedPhone);
    }
    return /^\d{10,15}$/.test(normalizedPhone);
}

export function buildPhoneLookupVariants(normalizedPhone) {
    const variants = new Set();
    if (!normalizedPhone) return [];
    variants.add(normalizedPhone);
    variants.add(`+${normalizedPhone}`);
    if (normalizedPhone.startsWith('201') && normalizedPhone.length === 12) {
        variants.add(`0${normalizedPhone.slice(2)}`);
    }
    return Array.from(variants);
}
