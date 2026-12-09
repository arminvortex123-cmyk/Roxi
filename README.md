# ROXI — دستیار هوشمند فارسی (نسخه‌ی آنلاین با حساب کاربری)

همان اپ ROXI با همان ظاهر و امکانات (تم تیره، پس‌زمینه‌ی متحرک، منوی سه‌خط، حالت‌های «چت/کد/تبدیل»،
حافظه، ورودی صوتی با کلمه‌ی بیدارباش «روکسی»، خواندن پاسخ با صدا، ابزار پیامک/تماس و PWA) — اما این بار:

* **ورود با شماره‌ی موبایل ایران و کد یک‌بارمصرف پیامکی**
* **گفتگوها، حافظه و مخاطبین روی سرور** (همگام بین دستگاه‌ها)
* **کلید هوش مصنوعی فقط روی سرور** و مسیر امن `/api/chat`
* **حذف کامل حساب و داده‌ها** از تنظیمات

---

## ۱) ساختار پوشه‌ها

```
.
├── server/
│   ├── index.js      مسیرهای Express: احراز هویت، گفتگوها، حافظه، مخاطبین، /api/chat
│   ├── config.js     خواندن متغیرهای محیطی (+لودر ساده‌ی .env برای اجرای محلی)
│   ├── db.js         لایه‌ی SQLite: users, otp_codes, otp_sends, chats, messages,
│   │                 memories, contacts, usage_daily + توابع دسترسی
│   ├── auth.js       امضای JWT (HS256)، کوکی HttpOnly، هش کد یک‌بارمصرف
│   ├── phone.js      اعتبارسنجی و یکسان‌سازی شماره‌ی ایران (۰۹… / +۹۸…)
│   ├── sms.js        واسط ارائه‌دهنده‌ی پیامک (کاوه‌نگار / ملی‌پیامک / Twilio / console)
│   └── ai.js         پروکسی Groq/OpenRouter + ابزارهای پیامک و تماس + سقف روزانه
├── public/           رابط کاربری (همان طراحی قبلی)
│   ├── index.html    صفحه‌ی ورود/ثبت‌نام + اپ اصلی + منو و دیالوگ‌ها
│   ├── styles.css    استایل‌ها (راست‌به‌چپ، تم قرمز/بنفش تیره، کاهش حرکت)
│   ├── app.js        منطق کلاینت: OTP، گفتگوها، حافظه، صدا، کلمه‌ی بیدارباش
│   ├── manifest.json و sw.js و icon-192.png و icon-512.png   (PWA)
├── scripts/test-api.js   تست خودکار مسیرهای API
├── Dockerfile        ایمیج Alpine برای استقرار
├── .env.example      نمونه‌ی همه‌ی متغیرها
└── package.json
```

## ۲) اجرای محلی

```bash
npm install
cp .env.example .env      # مقادیر را پر کنید
npm start                 # http://localhost:3000
npm test                  # تست خودکار API (پایگاه‌داده‌ی موقت)
```

اگر `GROQ_API_KEY` و کلید پیامک را خالی بگذارید، اپ **بالا می‌آید و کار می‌کند** اما:

* پیامک واقعی ارسال نمی‌شود؛ کد در حالت `console` فقط در لاگ سرور چاپ می‌شود.
* برای دموی محلی، `EXPOSE_DEV_OTP=true` کد را در پاسخ API برمی‌گرداند تا بتوانید وارد شوید.
  (این گزینه در تولید باید `false` باشد؛ در `NODE_ENV=production` به‌طور پیش‌فرض خاموش است.)
* `/api/chat` پیام فارسی روشن برمی‌گرداند: «سرویس هوش مصنوعی پیکربندی نشده است…».

## ۳) متغیرهای محیطی

همه در `.env.example` توضیح داده شده‌اند. مهم‌ترین‌ها:

| متغیر | توضیح |
|---|---|
| `SESSION_SECRET` | **الزامی در تولید**؛ رشته‌ی تصادفی ۳۲+ کاراکتری |
| `DATA_DIR` | مسیر فایل `roxi.db` (روی هاست باید ماندگار باشد) |
| `SMS_PROVIDER` | `auto` یا `kavenegar` / `melipayamak` / `twilio` / `console` |
| `KAVENEGAR_API_KEY` | کلید کاوه‌نگار (یا `MELIPAYAMAK_USERNAME`/`PASSWORD`، یا `TWILIO_*`) |
| `GROQ_API_KEY` | کلید Groq؛ جایگزین: `OPENROUTER_API_KEY` با `AI_PROVIDER=openrouter` |
| `AI_DAILY_LIMIT` | سقف پیام هر کاربر در روز (پیش‌فرض ۶۰) |
| `OTP_*` | اعتبار کد (۱۲۰ ثانیه)، فاصله‌ی ارسال مجدد (۶۰ ثانیه)، ۵ تلاش، ۳ بار در ساعت برای شماره و IP |

**هیچ‌کدام از این کلیدها به مرورگر نمی‌رود.** کلاینت فقط با `/api/*` کار می‌کند و
`Content-Security-Policy` اسکریپت را به `'self'` محدود می‌کند.

## ۴) API

| متد و مسیر | کار |
|---|---|
| `POST /api/auth/request-code` | `{phone, name?}` → ارسال OTP؛ پاسخ: `expiresIn`, `resendIn`, `isNewUser` |
| `POST /api/auth/verify` | `{phone, code}` → ساخت نشست (کوکی HttpOnly) و پروفایل |
| `POST /api/auth/logout` | خروج |
| `GET /api/auth/me` | پروفایل + سقف و مصرف روزانه |
| `DELETE /api/account` | حذف حساب و همه‌ی داده‌ها |
| `GET/POST /api/chats` | فهرست/ساخت گفتگو |
| `GET/PATCH/DELETE /api/chats/:id` | جزئیات (پیام‌ها)، تغییر عنوان/حالت، حذف |
| `POST /api/chat` | `{chatId?, text, mode}` → `{reply, actions[], usedToday}` |
| `GET/PUT /api/memories` | حافظه‌ی یادگیری |
| `GET/PUT /api/contacts` | مخاطبین (برای ابزار پیامک/تماس) |
| `POST /api/ai/test` | بررسی سلامت اتصال به ارائه‌دهنده |
| `GET /api/health` | وضعیت عمومی (بدون داده‌ی حساس) |

## ۵) استقرار گام‌به‌گام (هاست رایگان)

### الف) Render.com (پیشنهادی برای Express + SQLite)

1. مخزن را به Render وصل کنید: **New → Web Service → Build from a Git repository**.
2. `Build Command`: `npm ci --omit=dev` — `Start Command`: `npm start`.
3. در تب **Environment** متغیرها را اضافه کنید: `SESSION_SECRET`, `DATA_DIR=/var/data`,
   `SMS_PROVIDER`, `KAVENEGAR_API_KEY` (یا ملی‌پیامک/Twilio)، `GROQ_API_KEY`.
4. برای ماندگاری داده‌ها: **Add Disk** با Mount Path = `/var/data` (پلن رایگان Render دیسک ندارد؛
   بدون آن با هر ری‌استارت داده‌ها پاک می‌شوند — گزینه‌ی جایگزین: Neon/Supabase به‌جای SQLite).
5. دامنه‌ی `https://…onrender.com` به‌صورت خودکار HTTPS دارد.

### ب) Vercel (بدون تغییر کد، فقط برای فایل‌های استاتیک کافی نیست)

Vercel برای توابع سرورلس طراحی شده و فایل SQLite روی آن ماندگار نیست. اگر Vercel می‌خواهید،
`server/` را روی Render/Fly بگذارید و فقط `public/` را روی Vercel سرو کنید (CORS لازم می‌شود).
ساده‌ترین مسیر: همان Render یا Fly.io.

### ج) Cloudflare Workers

نیازمند بازنویسی لایه‌ی داده با D1/KV است؛ ساختار فعلی Express/SQLite با Workers سازگار نیست.
اگر این مسیر را می‌خواهید بگویید تا نسخه‌ی Workers + D1 ساخته شود.

### د) Fly.io / Docker

```bash
docker build -t roxi .
docker run -p 3000:3000 --env-file .env -v roxi_data:/data roxi
```

سپس دامنه‌ی HTTPS بگیرید (`fly launch` گواهی خودکار می‌دهد).

## ۶) پیامک: انتخاب ارائه‌دهنده

`server/sms.js` یک واسط واحد دارد؛ برای افزودن ارائه‌دهنده‌ی جدید فقط یک آبجکت با
`{ name, configured, send({phone, code}) }` به لیست اضافه کنید.

* **کاوه‌نگار**: `KAVENEGAR_API_KEY` + `KAVENEGAR_SENDER` (یا `KAVENEGAR_OTP_TEMPLATE` برای الگو)
* **ملی‌پیامک**: `MELIPAYAMAK_USERNAME` + `MELIPAYAMAK_PASSWORD` + `MELIPAYAMAK_SENDER`
* **Twilio**: `TWILIO_ACCOUNT_SID` + `TWILIO_AUTH_TOKEN` + `TWILIO_FROM`
* **Firebase Phone Auth**: چون تأیید در سمت مرورگر انجام می‌شود، باید توکن Firebase را در
  `/api/auth/verify` اعتبارسنجی کرد؛ در ساختار فعلی، Twilio/کاوه‌نگار ساده‌ترند.

> شماره‌ی کاربر در لاگ‌ها نوشته نمی‌شود (فقط نسخه‌ی ماسک‌شده) و کد یک‌بارمصرف به‌صورت هش SHA-256
> با نمک تصادفی ذخیره می‌شود.

## ۷) امنیت

* نشست: JWT امضاشده با HMAC-SHA256، در کوکی `HttpOnly; SameSite=Lax; Secure` (در HTTPS).
* OTP: ۶ رقم تصادفی، هش‌شده، اعتبار ۲ دقیقه، ۵ تلاش، ارسال مجدد ۶۰ ثانیه،
  ۳ ارسال در ساعت برای هر شماره و هر IP.
* اعتبارسنجی همه‌ی ورودی‌ها؛ پیام‌ها حداکثر ۴۰۰۰ کاراکتر؛ خروجی همه‌جا به‌صورت متن
  (`textContent`) درج می‌شود، بنابراین XSS ممکن نیست.
* سقف روزانه‌ی مصرف هوش مصنوعی برای هر کاربر (جدول `usage_daily`).
* خطاها با پیام فارسی روشن و کد ماشینی (`code`) برمی‌گردند.

## ۸) فرض‌ها (هر کدام یک خط)

1. شماره‌ها فقط ایرانی هستند و به شکل `+989xxxxxxxxx` یکسان‌سازی می‌شوند.
2. پیامک با **کد متنی** ارسال می‌شود؛ اگر قالب OTP در کاوه‌نگار دارید، `KAVENEGAR_OTP_TEMPLATE` را پر کنید.
3. یک پیامک واقعی نیاز به اعتبار خریداری‌شده در پنل ارائه‌دهنده دارد.
4. مدل پیش‌فرض Groq برابر `openai/gpt-oss-120b` است و با `GROQ_MODEL` قابل تغییر است.
5. سقف روزانه پیش‌فرض ۶۰ پیام برای هر کاربر است.
6. «حافظه» و «مخاطبین» به‌صورت فهرست JSON روی سرور نگهداری می‌شوند (برای حجم کوچک کافی است).
7. PWA و Service Worker فقط پوسته‌ی اپ را کش می‌کنند؛ داده‌ها همیشه از شبکه می‌آیند.
8. در پلن رایگان بدون دیسک ماندگار، SQLite موقتی است؛ برای تولید از دیسک ماندگار یا Postgres استفاده کنید.
