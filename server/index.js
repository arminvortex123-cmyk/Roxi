'use strict';
/** ROXI — سرور Express: احراز هویت موبایل، گفتگوها، حافظه، مخاطبین و پروکسی هوش مصنوعی */
const path = require('node:path');
const express = require('express');
const config = require('./config');
const db = require('./db');
const auth = require('./auth');
const sms = require('./sms');
const ai = require('./ai');
const { normalizeIranMobile, toLocal, maskPhone } = require('./phone');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

/* ------------------------------ امنیت پایه ------------------------------- */

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob:",
      "connect-src 'self'",
      "media-src 'self' blob:",
      "manifest-src 'self'",
      "worker-src 'self'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
  );
  if (auth.isSecureRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  next();
});

// HTTPS اجباری (پشت پروکسی میزبان)
app.use((req, res, next) => {
  if (!config.isProduction || !config.forceHttps) return next();
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (proto && proto !== 'https') {
    return res.redirect(308, `https://${req.headers.host}${req.originalUrl}`);
  }
  next();
});

app.use(express.json({ limit: '64kb' }));

// محافظ ساده در برابر درخواست‌های بین‌سایتی: فقط JSON برای تغییر داده
app.use((req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  if (!req.path.startsWith('/api/')) return next();
  const type = String(req.headers['content-type'] || '');
  if (!type.includes('application/json')) {
    return res.status(415).json({ error: 'درخواست باید از نوع JSON باشد.', code: 'bad_content_type' });
  }
  next();
});

// محدودیت نرخ عمومی برای API (سبک، در حافظه)
const buckets = new Map();
function rateLimit({ windowMs, max, keyPrefix }) {
  return (req, res, next) => {
    const key = `${keyPrefix}:${auth.clientIp(req)}`;
    const now = Date.now();
    const entry = buckets.get(key);
    if (!entry || now - entry.start > windowMs) {
      buckets.set(key, { start: now, count: 1 });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((windowMs - (now - entry.start)) / 1000)));
      return res.status(429).json({ error: 'درخواست‌های زیادی فرستاده شده. کمی بعد دوباره تلاش کنید.', code: 'rate_limited' });
    }
    next();
  };
}
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of buckets) if (now - entry.start > 60 * 60 * 1000) buckets.delete(key);
}, 10 * 60 * 1000).unref();

const publicUser = (user) => ({ id: user.id, name: user.name, phone: toLocal(user.phone), createdAt: user.created_at });

/* --------------------------------- سلامت --------------------------------- */

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    time: new Date().toISOString(),
    ai: { provider: ai.providerState().provider, configured: ai.isConfigured() },
    sms: sms.providerInfo(),
  });
});

/* ------------------------------ ثبت‌نام / ورود ---------------------------- */

app.post('/api/auth/request-code', rateLimit({ windowMs: 10 * 60 * 1000, max: 30, keyPrefix: 'req' }), async (req, res) => {
  const body = req.body || {};
  const phone = normalizeIranMobile(body.phone);
  if (!phone) {
    return res.status(400).json({ error: 'شماره موبایل معتبر نیست. نمونه: 09121234567 یا +989121234567', code: 'invalid_phone' });
  }
  let name = '';
  if (typeof body.name === 'string') name = body.name.trim().slice(0, 60);
  if (body.name !== undefined && typeof body.name !== 'string') {
    return res.status(400).json({ error: 'نام معتبر نیست.', code: 'invalid_name' });
  }

  const ip = auth.clientIp(req);
  const nowMs = Date.now();
  const hourAgo = nowMs - 60 * 60 * 1000;

  const sinceLast = nowMs - db.lastOtpSendAt(phone);
  if (sinceLast < config.otpResendSeconds * 1000) {
    const wait = Math.ceil((config.otpResendSeconds * 1000 - sinceLast) / 1000);
    return res.status(429).json({
      error: `برای ارسال دوباره‌ی کد ${wait} ثانیه صبر کنید.`,
      code: 'too_soon',
      retryAfter: wait,
    });
  }

  const phoneRow = db.countOtpSends({ phone, since: hourAgo });
  const ipRow = db.countOtpSends({ ip, since: hourAgo });
  if (phoneRow >= config.otpPerPhonePerHour) {
    return res.status(429).json({
      error: 'تعداد ارسال کد برای این شماره بیش از حد مجاز است. یک ساعت دیگر تلاش کنید.',
      code: 'phone_limit',
    });
  }
  if (ipRow >= config.otpPerIpPerHour) {
    return res.status(429).json({
      error: 'تعداد درخواست‌های کد از این اتصال زیاد بوده است. یک ساعت دیگر تلاش کنید.',
      code: 'ip_limit',
    });
  }

  db.purgeExpiredOtp();
  const code = auth.generateOtpCode();
  db.insertOtp({ phone, name, codeHash: auth.hashOtpCode(phone, code), expiresAt: nowMs + config.otpTtlSeconds * 1000 });
  db.logOtpSend({ phone, ip });

  const delivery = await sms.sendVerificationCode(phone, code);
  if (!delivery.ok) {
    console.warn(`[roxi] ارسال کد برای ${maskPhone(phone)} ناموفق بود (${delivery.provider})`);
    return res.status(502).json({
      error: 'ارسال پیامک انجام نشد. لطفاً چند لحظه بعد دوباره تلاش کنید.',
      code: 'sms_failed',
      provider: delivery.provider,
    });
  }

  const existing = db.findUserByPhone(phone);
  const payload = {
    ok: true,
    provider: delivery.provider,
    expiresIn: config.otpTtlSeconds,
    resendIn: config.otpResendSeconds,
    isNewUser: !existing,
  };
  if (delivery.dev && config.exposeDevOtp) {
    payload.dev = true;
    payload.devCode = code;
    payload.notice = 'سرویس پیامک پیکربندی نشده است؛ کد در این حالت فقط برای تست نمایش داده می‌شود.';
  }
  return res.json(payload);
});

app.post('/api/auth/verify', rateLimit({ windowMs: 10 * 60 * 1000, max: 60, keyPrefix: 'verify' }), (req, res) => {
  const body = req.body || {};
  const phone = normalizeIranMobile(body.phone);
  const code = String(body.code || '').trim();
  if (!phone) return res.status(400).json({ error: 'شماره موبایل معتبر نیست.', code: 'invalid_phone' });
  if (!/^\d{6}$/.test(code)) return res.status(400).json({ error: 'کد تأیید باید ۶ رقم باشد.', code: 'invalid_code' });

  const otp = db.latestOtp(phone);
  if (!otp) {
    return res.status(400).json({ error: 'کدی برای این شماره ثبت نشده است. دوباره درخواست کد بدهید.', code: 'no_code' });
  }
  if (otp.expires_at < Date.now()) {
    db.consumeOtp(otp.id);
    return res.status(400).json({ error: 'کد منقضی شده است. دوباره درخواست کد بدهید.', code: 'expired' });
  }
  if (otp.attempts >= config.otpMaxAttempts) {
    db.consumeOtp(otp.id);
    return res.status(429).json({ error: 'تعداد تلاش‌های اشتباه بیش از حد مجاز است. کد جدید بگیرید.', code: 'too_many_attempts' });
  }

  if (!auth.safeEqualHex(auth.hashOtpCode(phone, code), otp.code_hash)) {
    const attempts = db.bumpOtpAttempt(otp.id);
    const remaining = Math.max(0, config.otpMaxAttempts - attempts);
    if (remaining === 0) {
      db.consumeOtp(otp.id);
      return res.status(429).json({ error: 'کد نادرست بود و تعداد تلاش‌ها تمام شد. کد جدید بگیرید.', code: 'too_many_attempts' });
    }
    return res.status(400).json({ error: `کد نادرست است. ${remaining} تلاش دیگر باقی مانده.`, code: 'wrong_code', remaining });
  }

  db.consumeOtp(otp.id);
  let name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : '';
  if (!name && otp.name) name = otp.name;
  let user = db.findUserByPhone(phone);
  if (!user) {
    user = db.createUser({ name, phone });
  } else {
    db.touchUser(user.id, user.name ? '' : name);
    user = db.getUserById(user.id);
  }
  auth.setSessionCookie(req, res, user);
  console.log(`[roxi] ورود موفق ${maskPhone(phone)}`);
  return res.json({ ok: true, user: publicUser(user) });
});

app.post('/api/auth/logout', (req, res) => {
  const user = auth.currentUser(req);
  if (user) db.bumpTokenVersion(user.id);
  auth.clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/me', auth.requireAuth, (req, res) => {
  const day = new Date().toISOString().slice(0, 10);
  res.json({
    user: publicUser(req.user),
    dailyLimit: config.ai.dailyLimit,
    usedToday: db.usageToday(req.user.id, day),
    aiConfigured: ai.isConfigured(),
    sms: sms.providerInfo(),
  });
});

app.delete('/api/account', auth.requireAuth, (req, res) => {
  db.deleteUser(req.user.id);
  auth.clearSessionCookie(req, res);
  console.log(`[roxi] حساب ${maskPhone(req.user.phone)} و همه‌ی داده‌ها حذف شد`);
  res.json({ ok: true });
});

/* -------------------------------- گفتگوها -------------------------------- */

const validModes = new Set(['chat', 'code', 'convert']);

app.get('/api/chats', auth.requireAuth, (req, res) => {
  res.json({ chats: db.listChats(req.user.id) });
});

app.post('/api/chats', auth.requireAuth, (req, res) => {
  const mode = validModes.has((req.body || {}).mode) ? req.body.mode : 'chat';
  const chat = db.createChat(req.user.id, mode);
  res.status(201).json({ chat });
});

app.get('/api/chats/:id', auth.requireAuth, (req, res) => {
  const chat = db.getChat(req.user.id, req.params.id);
  if (!chat) return res.status(404).json({ error: 'گفتگو پیدا نشد.', code: 'not_found' });
  res.json({ chat, messages: db.listMessages(req.user.id, chat.id) });
});

app.patch('/api/chats/:id', auth.requireAuth, (req, res) => {
  const chat = db.getChat(req.user.id, req.params.id);
  if (!chat) return res.status(404).json({ error: 'گفتگو پیدا نشد.', code: 'not_found' });
  const title = String((req.body || {}).title || '').trim().slice(0, 80);
  db.renameChat(req.user.id, chat.id, title);
  res.json({ chat: db.getChat(req.user.id, chat.id) });
});

app.delete('/api/chats/:id', auth.requireAuth, (req, res) => {
  const chat = db.getChat(req.user.id, req.params.id);
  if (!chat) return res.status(404).json({ error: 'گفتگو پیدا نشد.', code: 'not_found' });
  db.deleteChat(req.user.id, chat.id);
  res.json({ ok: true });
});

/* ------------------------------ پیام / هوش مصنوعی ------------------------- */

app.post('/api/chat', auth.requireAuth, async (req, res, next) => {
  try {
    const body = req.body || {};
    const text = String(body.text || '').trim();
    if (!text) return res.status(400).json({ error: 'متن پیام خالی است.', code: 'empty_message' });
    if (text.length > 4000) {
      return res.status(400).json({ error: 'پیام بیش از حد بلند است (حداکثر ۴۰۰۰ نویسه).', code: 'too_long' });
    }
    const mode = validModes.has(body.mode) ? body.mode : 'chat';

    const day = new Date().toISOString().slice(0, 10);
    if (db.usageToday(req.user.id, day) >= config.ai.dailyLimit) {
      return res.status(429).json({
        error: `سقف پیام امروز شما (${config.ai.dailyLimit} پیام) پر شده است. فردا دوباره سر بزنید.`,
        code: 'daily_limit',
        limit: config.ai.dailyLimit,
      });
    }

    let chat = body.chatId ? db.getChat(req.user.id, body.chatId) : null;
    if (body.chatId && !chat) return res.status(404).json({ error: 'گفتگو پیدا نشد.', code: 'not_found' });
    if (!chat) chat = db.createChat(req.user.id, mode);

    db.addMessage({ chatId: chat.id, userId: req.user.id, role: 'user', content: text });
    if (!chat.title) db.renameChat(req.user.id, chat.id, text.slice(0, 32));

    const history = db.recentMessages(req.user.id, chat.id, 24);
    const memories = db.listMemories(req.user.id).map((row) => row.fact);
    const contacts = db.listContacts(req.user.id);

    const result = await ai.runAgent({
      history,
      mode,
      memories,
      contacts,
      model: body.model,
      onRemember: (fact) => db.addMemory(req.user.id, fact),
    });

    const reply = result.reply || 'آماده‌ام.';
    db.addMessage({ chatId: chat.id, userId: req.user.id, role: 'assistant', content: reply });
    db.touchChat(req.user.id, chat.id, mode);
    db.bumpUsage(req.user.id, day);

    const updated = db.getChat(req.user.id, chat.id);
    res.json({
      chatId: chat.id,
      title: updated ? updated.title : chat.title,
      mode,
      reply,
      actions: result.actions,
      model: result.model,
      usedToday: db.usageToday(req.user.id, day),
      dailyLimit: config.ai.dailyLimit,
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/ai/test', auth.requireAuth, async (req, res, next) => {
  try {
    const result = await ai.testConnection();
    res.json(result);
  } catch (error) {
    next(error);
  }
});

/* ------------------------------ حافظه و مخاطبین --------------------------- */

app.get('/api/memories', auth.requireAuth, (req, res) => {
  res.json({ memories: db.listMemories(req.user.id).map((row) => row.fact) });
});

app.put('/api/memories', auth.requireAuth, (req, res) => {
  const list = (req.body || {}).memories;
  if (!Array.isArray(list)) return res.status(400).json({ error: 'فهرست حافظه معتبر نیست.', code: 'invalid_memories' });
  const facts = list
    .filter((item) => typeof item === 'string')
    .map((item) => item.trim().slice(0, 300))
    .filter(Boolean)
    .slice(0, 60);
  db.replaceMemories(req.user.id, facts);
  res.json({ memories: db.listMemories(req.user.id).map((row) => row.fact) });
});

app.get('/api/contacts', auth.requireAuth, (req, res) => {
  res.json({ contacts: db.listContacts(req.user.id).map(({ name, phone }) => ({ name, phone })) });
});

app.put('/api/contacts', auth.requireAuth, (req, res) => {
  const list = (req.body || {}).contacts;
  if (!Array.isArray(list)) return res.status(400).json({ error: 'فهرست مخاطبین معتبر نیست.', code: 'invalid_contacts' });
  const contacts = list
    .filter((item) => item && typeof item.name === 'string' && typeof item.phone === 'string')
    .map((item) => ({ name: item.name.trim().slice(0, 60), phone: item.phone.trim().slice(0, 30) }))
    .filter((item) => item.name && /^\+?\d{4,}$/.test(item.phone.replace(/[\s-]/g, '')))
    .slice(0, 100);
  db.replaceContacts(req.user.id, contacts);
  res.json({ contacts: db.listContacts(req.user.id).map(({ name, phone }) => ({ name, phone })) });
});

/* -------------------------------- فایل‌های استاتیک ------------------------ */

app.use(
  express.static(config.publicDir, {
    index: 'index.html',
    setHeaders(res, filePath) {
      if (filePath.endsWith('sw.js') || filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  }),
);

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'این مسیر وجود ندارد.', code: 'not_found' });
});

app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  res.sendFile(path.join(config.publicDir, 'index.html'));
});

/* -------------------------------- خطاها ---------------------------------- */

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof ai.AiError) {
    return res.status(error.status || 502).json({ error: error.message, code: error.code });
  }
  if (error && error.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'بدنه‌ی درخواست JSON معتبر نیست.', code: 'bad_json' });
  }
  if (error && error.type === 'entity.too.large') {
    return res.status(413).json({ error: 'درخواست بیش از حد بزرگ است.', code: 'too_large' });
  }
  console.error('[roxi] خطای سرور:', error && error.message ? error.message : error);
  res.status(500).json({ error: 'خطای غیرمنتظره در سرور رخ داد. لطفاً دوباره تلاش کنید.', code: 'server_error' });
});

const server = app.listen(config.port, '0.0.0.0', () => {
  console.log(`[roxi] سرور روی پورت ${config.port} آماده است.`);
  console.log(`[roxi] پایگاه‌داده: ${db.dbFile}`);
  const aiState = ai.providerState();
  console.log(`[roxi] هوش مصنوعی: ${aiState.provider} (${aiState.key ? 'کلید تنظیم شده' : 'کلید تنظیم نشده'})`);
  const smsState = sms.providerInfo();
  console.log(`[roxi] پیامک: ${smsState.name}${smsState.real ? '' : ' — حالت تست (بدون ارسال واقعی)'}`);
});

function shutdown(signal) {
  console.log(`[roxi] ${signal}: خاموش شدن تدریجی`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

module.exports = app;
