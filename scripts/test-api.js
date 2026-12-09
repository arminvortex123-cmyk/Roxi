'use strict';
/**
 * تست خودکار API — سرور را با پایگاه‌داده‌ی موقت اجرا می‌کند و
 * مسیرهای ورود با OTP، نشست، گفتگو، حافظه، مخاطبین، محدودیت نرخ و حذف حساب را می‌سنجد.
 * اجرا: npm test
 */
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roxi-test-'));

let passed = 0;
const results = [];

function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed += 1; results.push(`PASS  ${name}`); })
    .catch((error) => { results.push(`FAIL  ${name}\n      ${error.message}`); throw error; });
}

async function call(pathname, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(BASE + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  let data = null;
  const text = await res.text();
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: res.status, data, headers: res.headers, text };
}

const cookieOf = (res) => {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0];
};

async function waitForServer(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch { /* هنوز بالا نیامده */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('سرور در زمان مقرر بالا نیامد.');
}

async function main() {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      SESSION_SECRET: 'test-secret-value-for-automated-checks',
      EXPOSE_DEV_OTP: 'true',
      SMS_PROVIDER: 'console',
      AI_PROVIDER: 'groq',
      GROQ_API_KEY: '',
      OPENROUTER_API_KEY: '',
      OTP_PER_PHONE_PER_HOUR: '3',
      OTP_PER_IP_PER_HOUR: '40',
      OTP_RESEND_SECONDS: '1',
      AI_DAILY_LIMIT: '2',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverLog = '';
  child.stdout.on('data', (d) => { serverLog += d.toString(); });
  child.stderr.on('data', (d) => { serverLog += d.toString(); });

  try {
    await waitForServer();

    await check('health عمومی و بدون کلید', async () => {
      const res = await call('/api/health');
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.ok, true);
      assert.strictEqual(res.data.ai.configured, false);
      assert.strictEqual(res.data.sms.real, false);
    });

    await check('صفحه‌ی اصلی و manifest سرو می‌شوند', async () => {
      const page = await call('/');
      assert.strictEqual(page.status, 200);
      assert.match(page.text, /ROXI/);
      assert.match(page.text, /id="login"/);
      assert.match(page.text, /id="drawer"/);
      const manifest = await call('/manifest.json');
      assert.strictEqual(manifest.status, 200);
      assert.strictEqual(manifest.data.short_name, 'ROXI');
    });

    await check('شماره‌ی نامعتبر رد می‌شود', async () => {
      const res = await call('/api/auth/request-code', { method: 'POST', body: { phone: '12345' } });
      assert.strictEqual(res.status, 400);
      assert.strictEqual(res.data.code, 'invalid_phone');
    });

    await check('ارسال کد و نمایش کد تست در حالت بدون سرویس پیامک', async () => {
      const res = await call('/api/auth/request-code', { method: 'POST', body: { phone: '0912 123 4567', name: 'آرمین' } });
      assert.strictEqual(res.status, 200, JSON.stringify(res.data));
      assert.match(String(res.data.devCode), /^\d{6}$/);
      assert.strictEqual(res.data.isNewUser, true);
      assert.strictEqual(res.data.expiresIn, 120);
      globalThis.devCode = res.data.devCode;
    });

    await check('ارسال مجدد پیش از پایان شمارش معکوس محدود می‌شود', async () => {
      const res = await call('/api/auth/request-code', { method: 'POST', body: { phone: '09121234567' } });
      assert.strictEqual(res.status, 429);
      assert.strictEqual(res.data.code, 'too_soon');
      assert.ok(res.data.retryAfter > 0);
    });

    await check('کد اشتباه تلاش را می‌شمارد', async () => {
      const wrong = globalThis.devCode === '000000' ? '111111' : '000000';
      const res = await call('/api/auth/verify', { method: 'POST', body: { phone: '09121234567', code: wrong } });
      assert.strictEqual(res.status, 400);
      assert.strictEqual(res.data.code, 'wrong_code');
      assert.strictEqual(res.data.remaining, 4);
    });

    let cookie = '';
    await check('کد صحیح نشست HttpOnly می‌دهد', async () => {
      const res = await call('/api/auth/verify', { method: 'POST', body: { phone: '09121234567', code: globalThis.devCode } });
      assert.strictEqual(res.status, 200, JSON.stringify(res.data));
      assert.strictEqual(res.data.user.phone, '09121234567');
      assert.strictEqual(res.data.user.name, 'آرمین');
      const raw = res.headers.get('set-cookie') || '';
      assert.match(raw, /HttpOnly/i);
      assert.match(raw, /SameSite=Lax/i);
      cookie = cookieOf(res);
      assert.ok(cookie.includes('roxi_session='));
    });

    await check('دسترسی بدون نشست ممنوع است', async () => {
      const res = await call('/api/chats');
      assert.strictEqual(res.status, 401);
      assert.strictEqual(res.data.code, 'unauthenticated');
    });

    await check('اطلاعات کاربر و سقف روزانه', async () => {
      const res = await call('/api/auth/me', { cookie });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.user.phone, '09121234567');
      assert.strictEqual(res.data.dailyLimit, 2);
    });

    await check('ساخت گفتگو و ذخیره‌ی پیام کاربر', async () => {
      const created = await call('/api/chats', { method: 'POST', body: { mode: 'code' }, cookie });
      assert.strictEqual(created.status, 201);
      globalThis.chatId = created.data.chat.id;

      const chat = await call('/api/chat', { method: 'POST', body: { chatId: globalThis.chatId, text: 'سلام روکسی', mode: 'code' }, cookie });
      // بدون کلید هوش مصنوعی، پروکسی خطای فارسی روشن برمی‌گرداند و پیام کاربر ذخیره می‌شود
      assert.strictEqual(chat.status, 503);
      assert.strictEqual(chat.data.code, 'ai_not_configured');
      assert.match(chat.data.error, /GROQ_API_KEY/);

      const detail = await call(`/api/chats/${globalThis.chatId}`, { cookie });
      assert.strictEqual(detail.status, 200);
      assert.strictEqual(detail.data.chat.mode, 'code');
      assert.strictEqual(detail.data.messages.length, 1);
      assert.strictEqual(detail.data.messages[0].content, 'سلام روکسی');
      assert.strictEqual(detail.data.messages[0].role, 'user');
    });

    await check('پیام خالی و پیام بلند رد می‌شوند', async () => {
      const empty = await call('/api/chat', { method: 'POST', body: { text: '   ' }, cookie });
      assert.strictEqual(empty.status, 400);
      const long = await call('/api/chat', { method: 'POST', body: { text: 'x'.repeat(4100) }, cookie });
      assert.strictEqual(long.status, 400);
      assert.strictEqual(long.data.code, 'too_long');
    });

    await check('حافظه و مخاطبین روی سرور ذخیره می‌شوند', async () => {
      const memories = await call('/api/memories', {
        method: 'PUT',
        cookie,
        body: { memories: ['اسم من آرمین است', 'قهوه دوست دارم'] },
      });
      assert.deepStrictEqual(memories.data.memories, ['اسم من آرمین است', 'قهوه دوست دارم']);

      const contacts = await call('/api/contacts', {
        method: 'PUT',
        cookie,
        body: { contacts: [{ name: 'مریم', phone: '09121112233' }, { name: 'بدون شماره', phone: 'abc' }] },
      });
      assert.strictEqual(contacts.data.contacts.length, 1);
      assert.strictEqual(contacts.data.contacts[0].name, 'مریم');

      const again = await call('/api/memories', { cookie });
      assert.strictEqual(again.data.memories.length, 2);
    });

    await check('داده‌های کاربر دیگر قابل دسترسی نیست', async () => {
      const other = await call('/api/auth/request-code', { method: 'POST', body: { phone: '09355556666' } });
      assert.strictEqual(other.status, 200);
      const verified = await call('/api/auth/verify', {
        method: 'POST',
        body: { phone: '09355556666', code: other.data.devCode },
      });
      assert.strictEqual(verified.status, 200);
      const otherCookie = cookieOf(verified);

      const stolen = await call(`/api/chats/${globalThis.chatId}`, { cookie: otherCookie });
      assert.strictEqual(stolen.status, 404);
      const list = await call('/api/chats', { cookie: otherCookie });
      assert.strictEqual(list.data.chats.length, 0);
    });

    await check('پس از ۵ تلاش اشتباه، کد قفل می‌شود', async () => {
      const phone = '09127778899';
      const sent = await call('/api/auth/request-code', { method: 'POST', body: { phone } });
      assert.strictEqual(sent.status, 200, JSON.stringify(sent.data));
      const wrong = sent.data.devCode === '000000' ? '111111' : '000000';
      let last = null;
      for (let i = 0; i < 5; i += 1) {
        last = await call('/api/auth/verify', { method: 'POST', body: { phone, code: wrong } });
      }
      assert.strictEqual(last.status, 429, JSON.stringify(last.data));
      assert.strictEqual(last.data.code, 'too_many_attempts');
      const correct = await call('/api/auth/verify', { method: 'POST', body: { phone, code: sent.data.devCode } });
      assert.strictEqual(correct.status, 400);
      assert.strictEqual(correct.data.code, 'no_code');
    });

    await check('حذف حساب همه‌ی داده‌ها را پاک می‌کند', async () => {
      const res = await call('/api/account', { method: 'DELETE', cookie, body: {} });
      assert.strictEqual(res.status, 200);
      const after = await call('/api/auth/me', { cookie });
      assert.strictEqual(after.status, 401);
      await new Promise((r) => setTimeout(r, 1100));
      const newSession = await call('/api/auth/request-code', { method: 'POST', body: { phone: '09121234567' } });
      assert.strictEqual(newSession.status, 200);
      assert.strictEqual(newSession.data.isNewUser, true);
    });

    await check('پاسخ JSON نامعتبر و مسیر ناشناخته', async () => {
      const bad = await fetch(`${BASE}/api/chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: '{oops',
      });
      assert.strictEqual(bad.status, 400);
      const missing = await call('/api/nope');
      assert.strictEqual(missing.status, 404);
      assert.strictEqual(missing.data.code, 'not_found');
    });

    await check('نشست پس از خروج باطل می‌شود', async () => {
      const login = await call('/api/auth/request-code', { method: 'POST', body: { phone: '09361112233' } });
      const verified = await call('/api/auth/verify', {
        method: 'POST',
        body: { phone: '09361112233', code: login.data.devCode },
      });
      const sessionCookie = cookieOf(verified);
      const out = await call('/api/auth/logout', { method: 'POST', cookie: sessionCookie, body: {} });
      assert.strictEqual(out.status, 200);
      const me = await call('/api/auth/me', { cookie: sessionCookie });
      assert.strictEqual(me.status, 401);
    });

    console.log(results.join('\n'));
    console.log(`\n✅ ${passed} بررسی موفق`);
  } catch (error) {
    console.log(results.join('\n'));
    console.error('\n❌ تست ناموفق:', error && error.message);
    console.error('\n--- لاگ سرور ---\n' + serverLog.slice(-3000));
    process.exitCode = 1;
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main();
