'use strict';
/**
 * واسط ارسال پیامک — ارائه‌دهنده قابل تعویض.
 * هر ارائه‌دهنده یک تابع send() دارد و کلیدها فقط از متغیرهای محیطی خوانده می‌شوند.
 *
 * انتخاب خودکار: اگر SMS_PROVIDER=auto باشد، اولین ارائه‌دهنده‌ی پیکربندی‌شده
 * (کاوه‌نگار → ملی‌پیامک → Twilio) استفاده می‌شود؛ در غیر این صورت حالت console
 * که کد را فقط در لاگ سرور می‌نویسد (برای توسعه/دموی بدون سرویس پیامک).
 */
const config = require('./config');
const { maskPhone } = require('./phone');

const textFor = (code, ttlSeconds) =>
  `ROXI\nکد ورود شما: ${code}\nاین کد تا ${Math.round(ttlSeconds / 60)} دقیقه معتبر است.`;

function normalizeForTwilio(phone) {
  return phone; // +98912... همان E.164 است
}

const providers = {
  kavenegar: {
    name: 'kavenegar',
    configured: () => Boolean(config.sms.kavenegarApiKey),
    async send({ phone, code, ttlSeconds }) {
      const apiKey = config.sms.kavenegarApiKey;
      const text = textFor(code, ttlSeconds);
      const params = new URLSearchParams();
      params.set('receptor', phone.replace('+98', '0'));
      if (config.sms.kavenegarSender) params.set('sender', config.sms.kavenegarSender);
      params.set('message', text);
      const url = `https://api.kavenegar.com/v1/${encodeURIComponent(apiKey)}/sms/send.json?${params.toString()}`;
      const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(15000) });
      const body = await res.json().catch(() => null);
      const ok = res.ok && body && Number(body.return && body.return.status) === 200;
      return { ok, provider: 'kavenegar', error: ok ? null : `پاسخ کاوه‌نگار: ${body && body.return ? body.return.message : res.status}` };
    },
  },

  melipayamak: {
    name: 'melipayamak',
    configured: () => Boolean(config.sms.melipayamakUsername && config.sms.melipayamakPassword),
    async send({ phone, code, ttlSeconds }) {
      const payload = new URLSearchParams({
        username: config.sms.melipayamakUsername,
        password: config.sms.melipayamakPassword,
        to: phone.replace('+98', '0'),
        from: config.sms.melipayamakSender || '',
        text: textFor(code, ttlSeconds),
        isflash: 'false',
      });
      const res = await fetch('https://rest.payamak-panel.com/api/SendSMS/SendSMS', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: payload.toString(),
        signal: AbortSignal.timeout(15000),
      });
      const body = await res.json().catch(() => null);
      // ملی‌پیامک در موفقیت شناسه‌ی عددی برمی‌گرداند و در خطا مقدار منفی.
      const value = body ? Number(body.Value ?? body.value ?? body.RetStatus) : NaN;
      const ok = res.ok && Number.isFinite(value) && value > 0;
      return { ok, provider: 'melipayamak', error: ok ? null : `پاسخ ملی‌پیامک: ${JSON.stringify(body).slice(0, 120)}` };
    },
  },

  twilio: {
    name: 'twilio',
    configured: () => Boolean(config.sms.twilioSid && config.sms.twilioToken && config.sms.twilioFrom),
    async send({ phone, code, ttlSeconds }) {
      const sid = config.sms.twilioSid;
      const auth = Buffer.from(`${sid}:${config.sms.twilioToken}`).toString('base64');
      const payload = new URLSearchParams({
        To: normalizeForTwilio(phone),
        From: config.sms.twilioFrom,
        Body: textFor(code, ttlSeconds),
      });
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: payload.toString(),
        signal: AbortSignal.timeout(15000),
      });
      const body = await res.json().catch(() => null);
      const ok = res.ok && body && body.sid;
      return { ok, provider: 'twilio', error: ok ? null : `پاسخ Twilio: ${body && body.message ? body.message : res.status}` };
    },
  },

  console: {
    name: 'console',
    configured: () => true,
    async send({ phone, code }) {
      console.log(`[roxi][sms:console] کد ${code} برای ${maskPhone(phone)} (ارائه‌دهنده‌ی پیامک پیکربندی نشده است)`);
      return { ok: true, provider: 'console', dev: true, error: null };
    },
  },
};

function activeProviderName() {
  const requested = config.sms.provider;
  if (requested && requested !== 'auto') return providers[requested] ? requested : 'console';
  for (const name of ['kavenegar', 'melipayamak', 'twilio']) {
    if (providers[name].configured()) return name;
  }
  return 'console';
}

/** اطلاعات عمومی برای نمایش در رابط کاربری (بدون هیچ کلیدی). */
function providerInfo() {
  const name = activeProviderName();
  return { name, real: name !== 'console' };
}

/**
 * ارسال کد تأیید. خروجی: { ok, provider, dev, error }
 * هرگز شماره یا کلید را در خطاها برنمی‌گرداند.
 */
async function sendVerificationCode(phone, code) {
  const name = activeProviderName();
  const provider = providers[name];
  try {
    const result = await provider.send({ phone, code, ttlSeconds: config.otpTtlSeconds });
    if (!result.ok) console.warn(`[roxi][sms] ارسال ناموفق با ${name}`);
    return result;
  } catch (error) {
    console.warn(`[roxi][sms] خطای شبکه با ${name}: ${error && error.message ? error.message : 'unknown'}`);
    return { ok: false, provider: name, error: 'سرویس پیامک در دسترس نیست.' };
  }
}

module.exports = { sendVerificationCode, providerInfo, activeProviderName };
