'use strict';
/**
 * پیکربندی سرور — همه‌ی مقادیر حساس فقط از متغیرهای محیطی خوانده می‌شوند.
 * یک لودر کوچک .env برای اجرای محلی اضافه شده است (در سرور واقعی از env استفاده کنید).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function loadDotEnv() {
  const file = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(file)) return;
  for (const rawLine of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (process.env[key] !== undefined) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}
loadDotEnv();

const num = (value, fallback) => {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const root = path.join(__dirname, '..');

const config = {
  root,
  isProduction: process.env.NODE_ENV === 'production',
  port: num(process.env.PORT, 3000),
  dataDir: process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(root, 'data'),
  publicDir: path.join(root, 'public'),

  // امنیت نشست
  sessionSecret:
    process.env.SESSION_SECRET ||
    crypto.randomBytes(32).toString('hex'),
  sessionSecretFromEnv: Boolean(process.env.SESSION_SECRET),
  sessionDays: num(process.env.SESSION_DAYS, 30),
  cookieName: 'roxi_session',
  forceHttps: process.env.FORCE_HTTPS !== 'false',

  // OTP
  otpTtlSeconds: num(process.env.OTP_TTL_SECONDS, 120), // ۲ دقیقه
  otpMaxAttempts: num(process.env.OTP_MAX_ATTEMPTS, 5), // حداکثر ۵ تلاش اشتباه
  otpResendSeconds: num(process.env.OTP_RESEND_SECONDS, 60), // شمارش معکوس ارسال مجدد
  otpPerPhonePerHour: num(process.env.OTP_PER_PHONE_PER_HOUR, 3), // ۳ بار در ساعت برای هر شماره
  otpPerIpPerHour: num(process.env.OTP_PER_IP_PER_HOUR, 3), // ۳ بار در ساعت برای هر IP
  otpPepper: process.env.OTP_PEPPER || '',

  // هوش مصنوعی (فقط سرور)
  ai: {
    provider: (process.env.AI_PROVIDER || 'groq').toLowerCase(), // groq | openrouter
    groqKey: process.env.GROQ_API_KEY || '',
    openrouterKey: process.env.OPENROUTER_API_KEY || '',
    model: process.env.AI_MODEL || 'openai/gpt-oss-120b',
    dailyLimit: num(process.env.AI_DAILY_LIMIT || process.env.DAILY_MESSAGE_LIMIT, 60),
    timeoutMs: num(process.env.AI_TIMEOUT_MS, 45000),
  },

  // پیامک
  sms: {
    provider: (process.env.SMS_PROVIDER || 'auto').toLowerCase(), // auto | kavenegar | melipayamak | twilio | console
    kavenegarApiKey: process.env.KAVENEGAR_API_KEY || '',
    kavenegarSender: process.env.KAVENEGAR_SENDER || '',
    kavenegarTemplate: process.env.KAVENEGAR_TEMPLATE || '',
    melipayamakUsername: process.env.MELIPAYAMAK_USERNAME || '',
    melipayamakPassword: process.env.MELIPAYAMAK_PASSWORD || '',
    melipayamakSender: process.env.MELIPAYAMAK_SENDER || '',
    twilioSid: process.env.TWILIO_ACCOUNT_SID || '',
    twilioToken: process.env.TWILIO_AUTH_TOKEN || '',
    twilioFrom: process.env.TWILIO_FROM || '',
  },
};

/** آیا کد OTP می‌تواند در پاسخ HTTP برگردد؟ فقط در حالت توسعه/دموی بدون سرویس پیامک. */
// کد تست فقط وقتی برگردانده می‌شود که هیچ سرویس پیامک واقعی پیکربندی نشده باشد
// (delivery.dev) و این گزینه صریحاً خاموش نشده باشد. با پیکربندی پیامک، هرگز کد برنمی‌گردد.
config.exposeDevOtp = process.env.EXPOSE_DEV_OTP !== 'false';

if (!config.sessionSecretFromEnv) {
  console.warn('[roxi] SESSION_SECRET تنظیم نشده؛ یک کلید موقت ساخته شد و با ری‌استارت نشست‌ها باطل می‌شوند.');
}

module.exports = config;
