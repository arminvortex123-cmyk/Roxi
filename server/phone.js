'use strict';
/** اعتبارسنجی و یکسان‌سازی شماره‌ی موبایل ایران (۰۹xxxxxxxxx / +989xxxxxxxxx) */

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

/** ارقام فارسی/عربی را به لاتین تبدیل می‌کند. */
function toLatinDigits(input) {
  return String(input)
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
}

/**
 * ورودی کاربر را به شکل یکسان +989xxxxxxxxx برمی‌گرداند یا null اگر معتبر نباشد.
 * پذیرش: 09xxxxxxxxx ، 9xxxxxxxxx ، +989xxxxxxxxx ، 00989xxxxxxxxx ، با فاصله/خط تیره.
 */
function normalizeIranMobile(input) {
  if (typeof input !== 'string' && typeof input !== 'number') return null;
  let value = toLatinDigits(input).replace(/[\s\-()._]/g, '');
  if (value.startsWith('00')) value = value.slice(2);
  if (value.startsWith('+')) value = value.slice(1);
  if (/^98\d{10}$/.test(value)) value = value.slice(2);
  else if (/^0\d{10}$/.test(value)) value = value.slice(1);
  if (!/^9\d{9}$/.test(value)) return null;
  return '+98' + value;
}

/** +989121234567 → 09121234567 (نمایش محلی) */
function toLocal(phone) {
  if (!/^\+98\d{10}$/.test(String(phone))) return String(phone || '');
  return '0' + String(phone).slice(3);
}

/** برای لاگ و نمایش امن: 0912***4567 */
function maskPhone(phone) {
  const local = toLocal(phone);
  if (local.length < 8) return '***';
  return local.slice(0, 4) + '***' + local.slice(-4);
}

module.exports = { normalizeIranMobile, toLocal, maskPhone, toLatinDigits };
