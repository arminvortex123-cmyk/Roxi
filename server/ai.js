'use strict';
/**
 * پروکسی هوش مصنوعی — کلید فقط روی سرور است و هرگز به مرورگر نمی‌رسد.
 * پیش‌فرض Groq؛ جایگزین OpenRouter. هر دو API سازگار با OpenAI هستند.
 */
const config = require('./config');

class AiError extends Error {
  constructor(message, status = 502, code = 'ai_error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const ALLOWED_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'send_sms',
      description:
        "Prepare an SMS in the phone's messaging app. 'to' is a contact name from the user's list or a phone number.",
      parameters: {
        type: 'object',
        properties: { to: { type: 'string' }, text: { type: 'string' } },
        required: ['to', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'call_phone',
      description: 'Open the dialer to call a contact name or number.',
      parameters: { type: 'object', properties: { to: { type: 'string' } }, required: ['to'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remember',
      description:
        'Save a lasting fact or preference about the user (name, likes, routines, plans) so you remember it in future chats.',
      parameters: { type: 'object', properties: { fact: { type: 'string' } }, required: ['fact'] },
    },
  },
];

const MODE_HINTS = {
  chat: '',
  code: ' حالت فعلی: «کد». تمرکزت روی نوشتن، بازبینی و توضیح کد است؛ کد را کامل و قابل اجرا داخل بلوک ``` بده و زبان را مشخص کن.',
  convert:
    ' حالت فعلی: «تبدیل». اگر کاربر تبدیل واحد، تاریخ (شمسی/میلادی)، ارز، متن یا فرمت خواست، دقیق تبدیل کن و اگر نرخ یا مبدأ لازم است صریح بپرس.',
};

function providerState() {
  const provider = config.ai.provider;
  if (provider === 'openrouter') {
    return { provider, key: config.ai.openrouterKey, url: 'https://openrouter.ai/api/v1/chat/completions' };
  }
  return { provider: 'groq', key: config.ai.groqKey, url: 'https://api.groq.com/openai/v1/chat/completions' };
}

function isConfigured() {
  return Boolean(providerState().key);
}

function resolveModel(requested) {
  if (typeof requested === 'string' && ALLOWED_MODELS.includes(requested)) return requested;
  return ALLOWED_MODELS.includes(config.ai.model) ? config.ai.model : ALLOWED_MODELS[0];
}

function buildSystemPrompt({ mode = 'chat', memories = [], contacts = [] }) {
  const contactMap = {};
  for (const contact of contacts) contactMap[contact.name] = contact.phone;
  return (
    'تو ROXI هستی، یک دستیار شخصی باهوش، آرام و وفادار شبیه جارویس. ' +
    'به زبان کاربر (پیش‌فرض فارسی) کوتاه و دوستانه جواب بده؛ جواب‌ها برای خواندن با صدا هم هستند، پس کوتاه باشند. ' +
    'کد را داخل ``` بگذار. مخاطبین کاربر: ' +
    JSON.stringify(contactMap) +
    '. برای پیام از send_sms و برای تماس از call_phone استفاده کن، و بعدش بگو کاربر باید دکمه‌ی ظاهرشده را بزند. ' +
    'هرگز نگو پیام فرستاده شد. آنچه درباره‌ی کاربر یاد گرفته‌ای: ' +
    (memories.join('؛ ') || 'هنوز چیزی نیست') +
    '. وقتی کاربر اطلاعات پایدار (اسم، علایق، عادت‌ها، برنامه‌ها) گفت با remember ذخیره کن.' +
    (MODE_HINTS[mode] || '')
  );
}

function resolveContactNumber(to, contacts) {
  const query = String(to || '').trim();
  if (!query) return null;
  const exact = contacts.find((contact) => contact.name === query);
  const partial = exact || contacts.find((contact) => contact.name.includes(query) || query.includes(contact.name));
  const raw = partial ? partial.phone : query;
  const digits = String(raw).replace(/[\s\-()]/g, '');
  if (!/^\+?\d{4,}$/.test(digits)) return null;
  return digits;
}

async function requestCompletion({ messages, model, tools }) {
  const state = providerState();
  if (!state.key) {
    throw new AiError(
      'کلید سرویس هوش مصنوعی روی سرور تنظیم نشده است. مدیر سایت باید GROQ_API_KEY (یا OPENROUTER_API_KEY) را در متغیرهای محیطی قرار دهد.',
      503,
      'ai_not_configured',
    );
  }
  const body = { model: resolveModel(model), messages, temperature: 0.6, max_tokens: 1600 };
  if (tools) body.tools = TOOLS;

  let response;
  try {
    response = await fetch(state.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${state.key}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.ai.timeoutMs),
    });
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new AiError('پاسخ سرویس هوش مصنوعی طول کشید. لطفاً دوباره تلاش کنید.', 504, 'ai_timeout');
    }
    throw new AiError('اتصال به سرویس هوش مصنوعی برقرار نشد. اینترنت سرور را بررسی کنید.', 502, 'ai_unreachable');
  }

  if (!response.ok) {
    let detail = '';
    try {
      const parsed = await response.json();
      detail = (parsed && parsed.error && (parsed.error.message || parsed.error)) || '';
    } catch {
      /* ignore */
    }
    if (response.status === 401 || response.status === 403) {
      throw new AiError('کلید سرویس هوش مصنوعی نامعتبر است. مدیر سایت باید کلید را بررسی کند.', 502, 'ai_auth');
    }
    if (response.status === 429) {
      throw new AiError('سقف مصرف سرویس هوش مصنوعی فعلاً پر شده است. چند دقیقه بعد دوباره تلاش کنید.', 429, 'ai_rate_limited');
    }
    throw new AiError(`خطای سرویس هوش مصنوعی (${response.status}). ${String(detail).slice(0, 160)}`, 502, 'ai_error');
  }

  const data = await response.json().catch(() => null);
  const message = data && data.choices && data.choices[0] && data.choices[0].message;
  if (!message) throw new AiError('پاسخ نامعتبر از سرویس هوش مصنوعی دریافت شد.', 502, 'ai_bad_response');
  return { message, model: body.model, provider: state.provider };
}

/**
 * اجرای یک نوبت گفتگو با حل ابزارها.
 * remember روی سرور ذخیره می‌شود؛ send_sms/call_phone فقط دکمه‌ی اقدام برمی‌گرداند.
 */
async function runAgent({ history, mode, memories, contacts, model, onRemember }) {
  const messages = [{ role: 'system', content: buildSystemPrompt({ mode, memories, contacts }) }, ...history];
  const actions = [];

  for (let round = 0; round < 4; round += 1) {
    const { message, model: usedModel, provider } = await requestCompletion({ messages, model, tools: true });

    if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
      messages.push({ role: 'assistant', content: message.content || '', tool_calls: message.tool_calls });
      for (const call of message.tool_calls) {
        let args = {};
        try {
          args = JSON.parse((call.function && call.function.arguments) || '{}');
        } catch {
          args = {};
        }
        const name = call.function && call.function.name;
        let result = '';
        if (name === 'remember') {
          const saved = onRemember(String(args.fact || ''));
          result = saved ? 'saved' : 'already known';
        } else if (name === 'send_sms' || name === 'call_phone') {
          const number = resolveContactNumber(args.to, contacts);
          if (!number) {
            result = `contact not found. known: ${contacts.map((contact) => contact.name).join(', ')}`;
          } else if (name === 'send_sms') {
            actions.push({
              label: `باز کردن پیام برای ${args.to}`,
              href: `sms:${number}?body=${encodeURIComponent(String(args.text || ''))}`,
            });
            result = 'draft ready; user must tap the button and press send';
          } else {
            actions.push({ label: `تماس با ${args.to}`, href: `tel:${number}` });
            result = 'dialer button ready; user must tap it';
          }
        } else {
          result = 'unknown tool';
        }
        messages.push({ role: 'tool', tool_call_id: call.id, content: result });
      }
      continue;
    }

    return { reply: String(message.content || '').trim(), actions, model: usedModel, provider };
  }

  return { reply: 'نتوانستم پاسخ را کامل کنم. لطفاً کوتاه‌تر بپرسید.', actions, model: resolveModel(model), provider: providerState().provider };
}

/** تست اتصال به سرویس هوش مصنوعی (برای دکمه‌ی «تست اتصال»). */
async function testConnection() {
  const { message, model, provider } = await requestCompletion({
    messages: [{ role: 'user', content: 'فقط بگو: وصل شدم' }],
    model: undefined,
    tools: false,
  });
  return { ok: true, provider, model, reply: String(message.content || '').trim() };
}

module.exports = { runAgent, testConnection, isConfigured, providerState, AiError, ALLOWED_MODELS };
