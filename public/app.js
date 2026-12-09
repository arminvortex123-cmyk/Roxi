'use strict';
/* ROXI — کلاینت: ورود با OTP، گفتگوهای سرور، حافظه، صدا و کلمه‌ی بیدارباش */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(`roxi_${key}`);
      return raw === null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(`roxi_${key}`, JSON.stringify(value)); } catch { /* حافظه پر است */ }
  },
  del(key) {
    try { localStorage.removeItem(`roxi_${key}`); } catch { /* بی‌اهمیت */ }
  },
};

const state = {
  user: null,
  chats: [],
  memories: [],
  contacts: [],
  chatId: null,
  mode: store.get('mode', 'chat'),
  history: [],
  busy: false,
  pendingPhone: '',
  usage: null,
  timer: null,
  installEvent: null,
};

const prefs = {
  model: store.get('model', 'openai/gpt-oss-120b'),
  voiceName: store.get('voice', ''),
  autoSpeak: store.get('autoSpeak', false),
  reduceMotion: store.get('reduceMotion', false),
};

/* --------------------------------- ابزارها -------------------------------- */

function toast(text, ms = 2600) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, ms);
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* پاسخ بدون بدنه */ }
  if (!res.ok) {
    const error = new Error((data && data.error) || 'ارتباط با سرور برقرار نشد.');
    error.status = res.status;
    error.code = data && data.code;
    error.data = data;
    throw error;
  }
  return data || {};
}

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[ch]));

/* رندر سبک مارک‌داون: کد، بلوک کد، پررنگ، خط جدید */
function md(text) {
  const safe = escapeHtml(text);
  const blocks = [];
  let out = safe.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    blocks.push(`<pre><code>${code.replace(/\n$/, '')}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  out = out
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[Number(i)]);
}

const normalizePhoneInput = (raw) => String(raw)
  .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
  .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
  .replace(/[\s\-()]/g, '');

/* ---------------------------------- ورود --------------------------------- */

function showAuth(message = '') {
  state.user = null;
  state.chatId = null;
  state.history = [];
  $('#app').hidden = true;
  $('#auth').hidden = false;
  closeDrawer();
  $('#authError').textContent = message;
  setTimeout(() => $('#authPhone').focus(), 60);
}

function showApp() {
  $('#auth').hidden = true;
  $('#app').hidden = false;
}

function startCountdown(seconds) {
  clearInterval(state.timer);
  let left = seconds;
  const timerEl = $('#otpTimer');
  const resendBtn = $('#resend');
  resendBtn.disabled = true;
  const paint = () => {
    const m = Math.floor(left / 60);
    const s = left % 60;
    timerEl.textContent = `${m}:${String(s).padStart(2, '0')}`;
    if (left <= 0) {
      clearInterval(state.timer);
      timerEl.textContent = 'کد منقضی شد';
      resendBtn.disabled = false;
      return;
    }
    left -= 1;
  };
  paint();
  state.timer = setInterval(paint, 1000);
}

async function requestCode({ resend = false } = {}) {
  const phone = normalizePhoneInput($('#authPhone').value);
  const name = $('#authName').value.trim();
  const errEl = $('#authError');
  errEl.textContent = '';
  if (!/^(?:\+98|0098|98|0)?9\d{9}$/.test(phone)) {
    errEl.textContent = 'شماره موبایل معتبر نیست. نمونه: 09121234567';
    return;
  }
  const btn = $('#sendCode');
  btn.disabled = true;
  btn.textContent = resend ? 'در حال ارسال…' : 'در حال ارسال کد…';
  try {
    const data = await api('/auth/request-code', { method: 'POST', body: { phone, name } });
    state.pendingPhone = phone;
    $('#phoneEcho').textContent = phone;
    $('#phoneForm').hidden = true;
    $('#otpForm').hidden = false;
    $('#authSub').textContent = 'کد پیامک‌شده را وارد کن.';
    $('#otpCode').value = '';
    $('#otpCode').focus();
    startCountdown(data.resendIn || 60);
    if (data.dev && data.devCode) {
      const notice = $('#authNotice');
      notice.hidden = false;
      notice.innerHTML = `${escapeHtml(data.notice || 'حالت تست')}<span class="devcode">${escapeHtml(data.devCode)}</span>`;
    }
    toast('کد تأیید ارسال شد.');
  } catch (error) {
    errEl.textContent = error.message;
    if (error.code === 'too_soon' && error.data && error.data.retryAfter) {
      $('#otpForm').hidden = false;
      $('#phoneForm').hidden = true;
      $('#phoneEcho').textContent = phone;
      state.pendingPhone = phone;
      startCountdown(error.data.retryAfter);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = 'ارسال کد تأیید';
  }
}

async function verifyCode() {
  const code = normalizePhoneInput($('#otpCode').value);
  const errEl = $('#authError');
  errEl.textContent = '';
  if (!/^\d{6}$/.test(code)) {
    errEl.textContent = 'کد تأیید باید ۶ رقم باشد.';
    return;
  }
  const btn = $('#verifyCode');
  btn.disabled = true;
  btn.textContent = 'در حال بررسی…';
  try {
    const data = await api('/auth/verify', {
      method: 'POST',
      body: { phone: state.pendingPhone, code, name: $('#authName').value.trim() },
    });
    state.user = data.user;
    clearInterval(state.timer);
    $('#authNotice').hidden = true;
    await enterApp();
  } catch (error) {
    errEl.textContent = error.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'تأیید و ورود';
  }
}

/* ---------------------------------- اپ ----------------------------------- */

async function enterApp() {
  showApp();
  $('#userName').textContent = state.user.name || 'کاربر روکسی';
  $('#userPhone').textContent = state.user.phone;
  updateUsage();
  applyPrefs();
  await loadWorkspace();
}

async function loadWorkspace() {
  try {
    const [chats, memories, contacts] = await Promise.all([
      api('/chats'),
      api('/memories'),
      api('/contacts'),
    ]);
    state.chats = chats.chats || [];
    state.memories = memories.memories || [];
    state.contacts = contacts.contacts || [];
    renderChatList();
    fillSettings();
  } catch (error) {
    if (error.status === 401) showAuth('نشست شما منقضی شده است. دوباره وارد شوید.');
    else toast(error.message);
  }
}

function updateUsage() {
  const el = $('#usage');
  if (!state.usage) {
    el.textContent = 'گفتگوها، حافظه و مخاطبین روی سرور ذخیره می‌شوند.';
    return;
  }
  el.textContent = `پیام امروز: ${state.usage.used} از ${state.usage.limit}`;
}

function setBusy(value) {
  state.busy = value;
  document.body.classList.toggle('busy', value);
  $('#send').disabled = value;
  $('#status').textContent = value ? 'در حال فکر کردن…' : 'آماده';
}

function hideWelcome() {
  const welcome = $('#welcome');
  if (welcome) welcome.remove();
}

function scrollDown() {
  const main = $('#chat');
  main.scrollTop = main.scrollHeight;
}

function addBubble(role, html) {
  hideWelcome();
  const el = document.createElement('div');
  el.className = `msg ${role}`;
  el.innerHTML = html;
  $('#chat').appendChild(el);
  scrollDown();
  return el;
}

function renderChat(history) {
  const main = $('#chat');
  main.innerHTML = '';
  if (!history.length) {
    main.innerHTML = $('#welcome') ? '' : '';
    main.innerHTML = `
      <div class="empty" id="welcome">
        <div class="orb"></div>
        <h2>سلام، من روکسی‌ام</h2>
        <p>هر چیزی بپرسی، جواب می‌دهم. می‌توانی حالت «کد» یا «تبدیل» را هم انتخاب کنی.</p>
        <div class="chips">
          <button class="chip" data-s="یک جمله‌ی انگیزشی برای شروع روز بنویس">جمله‌ی انگیزشی</button>
          <button class="chip" data-s="یک تابع پایتون برای معکوس کردن رشته بنویس">نمونه کد</button>
          <button class="chip" data-s="۵ ایده برای یک اپلیکیشن موبایل بده">ایده‌ی اپ</button>
        </div>
      </div>`;
    return;
  }
  for (const message of history) {
    if (message.role === 'user') addBubble('user', md(message.content));
    else addBubble('bot', md(message.content));
  }
}

function actionsHtml(actions) {
  if (!Array.isArray(actions) || !actions.length) return '';
  return actions.map((action) => {
    if (action.type === 'sms') {
      return `<a class="act" href="sms:${encodeURIComponent(action.phone)}?body=${encodeURIComponent(action.body || '')}">📩 ارسال پیامک به ${escapeHtml(action.phone)}</a>`;
    }
    if (action.type === 'call') {
      return `<a class="act" href="tel:${encodeURIComponent(action.phone)}">📞 تماس با ${escapeHtml(action.phone)}</a>`;
    }
    return '';
  }).join('');
}

async function ask(rawText, viaVoice = false) {
  const text = String(rawText || '').trim();
  if (!text || state.busy) return;
  $('#input').value = '';
  autoGrow();
  addBubble('user', md(text));
  state.history.push({ role: 'user', content: text });
  const bubble = addBubble('bot', '<span class="dots"><span></span><span></span><span></span></span>');
  setBusy(true);
  try {
    const data = await api('/chat', {
      method: 'POST',
      body: { chatId: state.chatId, text, mode: state.mode, model: prefs.model },
    });
    state.chatId = data.chatId;
    state.history.push({ role: 'assistant', content: data.reply });
    bubble.innerHTML = md(data.reply) + actionsHtml(data.actions);
    state.usage = { used: data.usedToday, limit: data.dailyLimit };
    updateUsage();
    if (data.mode) setMode(data.mode, false);
    state.chatsStale = true;
    if (prefs.autoSpeak || viaVoice) speak(data.reply);
  } catch (error) {
    bubble.classList.add('err');
    bubble.textContent = error.message;
    if (error.status === 401) {
      showAuth('نشست شما منقضی شده است. دوباره وارد شوید.');
    } else if (error.code === 'daily_limit') {
      state.usage = { used: error.data.limit, limit: error.data.limit };
      updateUsage();
    }
  } finally {
    setBusy(false);
    scrollDown();
  }
}

function setMode(mode, notify = true) {
  state.mode = ['chat', 'code', 'convert'].includes(mode) ? mode : 'chat';
  store.set('mode', state.mode);
  $$('.mode[data-mode]').forEach((btn) => {
    const on = btn.dataset.mode === state.mode;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-selected', String(on));
  });
  $$('.mode[data-dmode]').forEach((btn) => btn.classList.toggle('on', btn.dataset.dmode === state.mode));
  if (notify) {
    const labels = { chat: 'حالت گفتگو', code: 'حالت کد', convert: 'حالت تبدیل' };
    toast(labels[state.mode]);
  }
}

/* ------------------------------ گفتگوهای من ------------------------------- */

function renderChatList() {
  const list = $('#chatlist');
  if (!state.chats.length) {
    list.innerHTML = '<small>هنوز گفتگویی ذخیره نشده است.</small>';
    return;
  }
  list.innerHTML = '';
  for (const chat of state.chats) {
    const row = document.createElement('div');
    row.className = 'crow';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'ctitle';
    open.textContent = chat.title || 'گفتگوی بدون عنوان';
    open.addEventListener('click', () => openChat(chat.id));
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'cdel';
    del.textContent = '✕';
    del.title = 'حذف گفتگو';
    del.addEventListener('click', () => removeChat(chat.id));
    row.append(open, del);
    list.appendChild(row);
  }
}

async function refreshChats() {
  try {
    const data = await api('/chats');
    state.chats = data.chats || [];
    state.chatsStale = false;
    renderChatList();
  } catch { /* بی‌صدا */ }
}

async function openChat(id) {
  try {
    const data = await api(`/chats/${id}`);
    state.chatId = data.chat.id;
    state.history = (data.messages || []).map(({ role, content }) => ({ role, content }));
    renderChat(state.history);
    if (data.chat.mode) setMode(data.chat.mode, false);
    $('#chatsDlg').close();
    scrollDown();
  } catch (error) {
    toast(error.message);
  }
}

async function removeChat(id) {
  try {
    await api(`/chats/${id}`, { method: 'DELETE' });
    state.chats = state.chats.filter((chat) => chat.id !== id);
    renderChatList();
    if (state.chatId === id) newChat();
    toast('گفتگو حذف شد.');
  } catch (error) {
    toast(error.message);
  }
}

function newChat() {
  state.chatId = null;
  state.history = [];
  renderChat([]);
  $('#chatsDlg').close();
  closeDrawer();
  $('#input').focus();
}

/* -------------------------------- منوی کشویی ------------------------------ */

function openDrawer() {
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
  $('#scrim').hidden = false;
  $('#menuBtn').setAttribute('aria-expanded', 'true');
  if (state.chatsStale) refreshChats();
}

function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  $('#scrim').hidden = true;
  $('#menuBtn').setAttribute('aria-expanded', 'false');
}

/* --------------------------------- تنظیمات -------------------------------- */

function fillSettings() {
  $('#memBox').value = state.memories.join('\n');
  $('#contactsBox').value = state.contacts.map((c) => `${c.name}, ${c.phone}`).join('\n');
}

function parseContacts(text) {
  return text.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const parts = line.split(/[,،]/).map((p) => p.trim());
    return { name: parts[0] || '', phone: (parts[1] || '').replace(/[\s-]/g, '') };
  }).filter((c) => c.name && c.phone);
}

async function saveSettings() {
  const btn = $('#saveSet');
  btn.disabled = true;
  try {
    const memories = $('#memBox').value.split('\n').map((s) => s.trim()).filter(Boolean);
    const contacts = parseContacts($('#contactsBox').value);
    const [memRes, conRes] = await Promise.all([
      api('/memories', { method: 'PUT', body: { memories } }),
      api('/contacts', { method: 'PUT', body: { contacts } }),
    ]);
    state.memories = memRes.memories || [];
    state.contacts = conRes.contacts || [];
    prefs.model = $('#model').value;
    prefs.voiceName = $('#voiceSel').value;
    prefs.autoSpeak = $('#autoSpeak').checked;
    prefs.reduceMotion = $('#reduceMotion').checked;
    store.set('model', prefs.model);
    store.set('voice', prefs.voiceName);
    store.set('autoSpeak', prefs.autoSpeak);
    store.set('reduceMotion', prefs.reduceMotion);
    applyPrefs();
    $('#settings').close();
    toast('تنظیمات ذخیره شد.');
  } catch (error) {
    toast(error.message);
  } finally {
    btn.disabled = false;
  }
}

function applyPrefs() {
  $('#model').value = prefs.model;
  $('#autoSpeak').checked = prefs.autoSpeak;
  $('#reduceMotion').checked = prefs.reduceMotion;
  document.body.classList.toggle('reduce-motion', Boolean(prefs.reduceMotion));
  if (prefs.voiceName) $('#voiceSel').value = prefs.voiceName;
  $('#speakBtn').classList.toggle('on', prefs.autoSpeak);
  $('#speakBtn').setAttribute('aria-pressed', String(prefs.autoSpeak));
}

/* ---------------------------------- صدا ----------------------------------- */

const speech = {
  supported: typeof window.speechSynthesis !== 'undefined',
  voices: [],
  load() {
    if (!this.supported) return;
    this.voices = window.speechSynthesis.getVoices();
    const select = $('#voiceSel');
    const fa = this.voices.filter((v) => /fa|persian/i.test(v.lang));
    const list = fa.length ? fa : this.voices;
    select.innerHTML = list.map((v) => `<option value="${escapeHtml(v.name)}">${escapeHtml(v.name)} (${escapeHtml(v.lang)})</option>`).join('');
    if (prefs.voiceName && list.some((v) => v.name === prefs.voiceName)) select.value = prefs.voiceName;
  },
};

function speak(text) {
  if (!speech.supported) {
    toast('مرورگر شما از خواندن صوتی پشتیبانی نمی‌کند.');
    return;
  }
  const clean = String(text)
    .replace(/```[\s\S]*?```/g, ' کد ')
    .replace(/[*`#>_]/g, '')
    .slice(0, 4000);
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(clean);
  utterance.lang = 'fa-IR';
  const chosen = speech.voices.find((v) => v.name === $('#voiceSel').value)
    || speech.voices.find((v) => /fa/i.test(v.lang));
  if (chosen) utterance.voice = chosen;
  utterance.rate = 1;
  utterance.pitch = 1;
  window.speechSynthesis.speak(utterance);
}

const recognition = {
  api: window.SpeechRecognition || window.webkitSpeechRecognition,
  instance: null,
  wake: false,
  busy: false,
  create(continuous) {
    if (!this.api) return null;
    const rec = new this.api();
    rec.lang = 'fa-IR';
    rec.interimResults = false;
    rec.continuous = continuous;
    rec.maxAlternatives = 1;
    return rec;
  },
  listenOnce() {
    if (!this.api) { toast('مرورگر شما از ورودی صوتی پشتیبانی نمی‌کند.'); return; }
    if (this.busy) return;
    const rec = this.create(false);
    if (!rec) return;
    this.busy = true;
    $('#micBtn').classList.add('on');
    $('#status').textContent = 'می‌شنوم…';
    rec.onresult = (event) => {
      const text = event.results[0][0].transcript.trim();
      if (text) ask(text, true);
    };
    rec.onerror = (event) => {
      if (event.error === 'not-allowed') toast('دسترسی به میکروفون داده نشد.');
      else if (event.error !== 'aborted') toast('صدایی شنیده نشد. دوباره تلاش کنید.');
    };
    rec.onend = () => {
      this.busy = false;
      $('#micBtn').classList.remove('on');
      $('#status').textContent = 'آماده';
    };
    try { rec.start(); } catch { this.busy = false; }
  },
  startWake() {
    if (!this.api) { toast('مرورگر شما از ورودی صوتی پشتیبانی نمی‌کند.'); return; }
    this.stopWake();
    this.wake = true;
    const rec = this.create(true);
    if (!rec) return;
    this.instance = rec;
    rec.onresult = (event) => {
      const last = event.results[event.results.length - 1];
      const text = last[0].transcript.trim();
      if (!/روکسی|roxi/i.test(text)) return;
      const command = text.replace(/^(هی|سلام)?\s*(روکسی|roxi)/i, '').trim();
      if (command) ask(command, true);
      else { toast('بله؟ بپرس.'); speak('بله؟'); }
    };
    rec.onerror = (event) => {
      if (event.error === 'not-allowed') {
        this.stopWake();
        toast('دسترسی به میکروفون داده نشد.');
      }
    };
    rec.onend = () => {
      if (this.wake) { try { rec.start(); } catch { /* در حال شروع است */ } }
    };
    try { rec.start(); } catch { /* از قبل فعال است */ }
    $('#wakeBtn').classList.add('on');
    $('#wakeBtn').setAttribute('aria-pressed', 'true');
    toast('کلمه‌ی بیدارباش فعال شد؛ بگو «روکسی».');
  },
  stopWake() {
    this.wake = false;
    if (this.instance) {
      try { this.instance.onend = null; this.instance.stop(); } catch { /* بی‌اهمیت */ }
      this.instance = null;
    }
    $('#wakeBtn').classList.remove('on');
    $('#wakeBtn').setAttribute('aria-pressed', 'false');
  },
};

/* --------------------------------- خروج ----------------------------------- */

async function logout() {
  try { await api('/auth/logout', { method: 'POST', body: {} }); } catch { /* بی‌اهمیت */ }
  recognition.stopWake();
  closeDrawer();
  $('#settings').close();
  showAuth('از حساب خارج شدید.');
}

async function deleteAccount() {
  const ok = window.confirm('حساب شما و همه‌ی گفتگوها، حافظه و مخاطبین برای همیشه حذف می‌شود. مطمئن هستید؟');
  if (!ok) return;
  try {
    await api('/account', { method: 'DELETE', body: {} });
    recognition.stopWake();
    closeDrawer();
    $('#settings').close();
    showAuth('حساب شما و همه‌ی داده‌ها حذف شد.');
  } catch (error) {
    toast(error.message);
  }
}

/* --------------------------------- رویدادها -------------------------------- */

function autoGrow() {
  const input = $('#input');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
}

function bindEvents() {
  $('#phoneForm').addEventListener('submit', (event) => {
    event.preventDefault();
    requestCode();
  });
  $('#otpForm').addEventListener('submit', (event) => {
    event.preventDefault();
    verifyCode();
  });
  $('#resend').addEventListener('click', () => requestCode({ resend: true }));
  $('#changePhone').addEventListener('click', () => {
    clearInterval(state.timer);
    $('#otpForm').hidden = true;
    $('#phoneForm').hidden = false;
    $('#authError').textContent = '';
    $('#authNotice').hidden = true;
    $('#authPhone').focus();
  });
  $('#otpCode').addEventListener('input', (event) => {
    event.target.value = normalizePhoneInput(event.target.value).replace(/\D/g, '').slice(0, 6);
  });

  $('#menuBtn').addEventListener('click', openDrawer);
  $('#scrim').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeDrawer();
  });

  $('#drawer').addEventListener('click', async (event) => {
    const modeBtn = event.target.closest('[data-dmode]');
    if (modeBtn) { setMode(modeBtn.dataset.dmode); return; }
    const btn = event.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'new') newChat();
    if (act === 'chats') { closeDrawer(); $('#chatsDlg').showModal(); refreshChats(); }
    if (act === 'settings') { closeDrawer(); $('#settings').showModal(); }
    if (act === 'sms') { closeDrawer(); $('#smsDlg').showModal(); }
    if (act === 'logout') logout();
    if (act === 'delete') deleteAccount();
    if (act === 'install') {
      closeDrawer();
      if (state.installEvent) {
        state.installEvent.prompt();
        state.installEvent = null;
      } else {
        toast('برای نصب، از منوی مرورگر «افزودن به صفحه‌ی اصلی» را انتخاب کنید.');
      }
    }
  });

  $$('.mode[data-mode]').forEach((btn) => btn.addEventListener('click', () => setMode(btn.dataset.mode)));

  $('#form').addEventListener('submit', (event) => {
    event.preventDefault();
    ask($('#input').value);
  });
  $('#input').addEventListener('input', autoGrow);
  $('#input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      ask($('#input').value);
    }
  });

  $('#chat').addEventListener('click', (event) => {
    const chip = event.target.closest('.chip');
    if (chip) ask(chip.dataset.s);
  });

  $('#micBtn').addEventListener('click', () => recognition.listenOnce());
  $('#wakeBtn').addEventListener('click', () => {
    if (recognition.wake) { recognition.stopWake(); toast('کلمه‌ی بیدارباش خاموش شد.'); }
    else recognition.startWake();
  });
  $('#speakBtn').addEventListener('click', () => {
    prefs.autoSpeak = !prefs.autoSpeak;
    store.set('autoSpeak', prefs.autoSpeak);
    applyPrefs();
    toast(prefs.autoSpeak ? 'خواندن خودکار پاسخ‌ها روشن شد.' : 'خواندن خودکار خاموش شد.');
  });

  $('#saveSet').addEventListener('click', saveSettings);
  $('#logoutBtn').addEventListener('click', logout);
  $('#deleteBtn').addEventListener('click', deleteAccount);
  $$('[data-close]').forEach((btn) => btn.addEventListener('click', () => btn.closest('dialog').close()));

  $('#test').addEventListener('click', async () => {
    const out = $('#testout');
    out.textContent = 'در حال تست…';
    try {
      const data = await api('/ai/test', { method: 'POST', body: {} });
      out.textContent = `اتصال برقرار است (${data.provider} · ${data.model})`;
    } catch (error) {
      out.textContent = error.message;
    }
  });

  $('#sendSms').addEventListener('click', () => {
    const phone = normalizePhoneInput($('#smsTo').value);
    if (!phone) { toast('شماره‌ی گیرنده را وارد کنید.'); return; }
    window.location.href = `sms:${encodeURIComponent(phone)}?body=${encodeURIComponent($('#smsText').value)}`;
  });
  $('#callBtn').addEventListener('click', () => {
    const phone = normalizePhoneInput($('#smsTo').value);
    if (!phone) { toast('شماره‌ی گیرنده را وارد کنید.'); return; }
    window.location.href = `tel:${encodeURIComponent(phone)}`;
  });

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    state.installEvent = event;
  });

  if (speech.supported) {
    speech.load();
    window.speechSynthesis.addEventListener('voiceschanged', () => speech.load());
  }
}

async function boot() {
  bindEvents();
  setMode(state.mode, false);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* بی‌اهمیت */ });
  }
  try {
    const data = await api('/auth/me');
    state.user = data.user;
    if (data.dailyLimit) state.usage = { used: data.usedToday || 0, limit: data.dailyLimit };
    await enterApp();
  } catch {
    showAuth();
  }
}

document.addEventListener('DOMContentLoaded', boot);
