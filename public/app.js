'use strict';

/* ROXI — نسخه ۳: طراحی orb + منوی کشویی، با حساب کاربری و ذخیره‌سازی روی سرور */

const $ = (sel) => document.querySelector(sel);
const chatEl = $('#chat');
const inputEl = $('#input');
const sendBtn = $('#send');
const dlg = $('#dlg');

const DOTS = '<span class="dots"><span></span><span></span><span></span></span>';
const MODES = {
  chat: { n: '', ph: 'با روکسی حرف بزن...' },
  code: { n: 'حالت کد', ph: 'کدت را بنویس یا بچسبان، یا بگو چی بسازم...' },
  convert: { n: 'حالت تبدیل', ph: 'متن، کد یا واحد را بنویس و بگو به چه تبدیل شود...' },
};

const state = {
  user: null,
  mode: 'chat',
  chats: [],
  currentId: null,
  messages: [],
  memories: [],
  contacts: [],
  usage: { usedToday: 0, dailyLimit: 0 },
  aiConfigured: false,
  wakeOn: false,
  pendingLogin: null,
  resendTimer: null,
  busy: false,
};

const EMPTY_HTML = $('#empty').outerHTML;

const lsGet = (key, fallback) => {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
};
const lsSet = (key, value) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* حالت ناشناس یا حافظه‌ی پر */
  }
};

/* ------------------------------- ارتباط با سرور --------------------------- */

async function api(path, options = {}) {
  const init = { method: options.method || 'GET', credentials: 'same-origin', headers: {} };
  if (options.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch {
    const offline = new Error('اتصال به سرور برقرار نشد. اینترنت را بررسی کنید.');
    offline.status = 0;
    throw offline;
  }
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    const error = new Error(data.error || 'خطا در ارتباط با سرور (' + res.status + ')');
    error.status = res.status;
    error.code = data.code;
    error.data = data;
    throw error;
  }
  return data;
}

/* --------------------------------- نمایش ---------------------------------- */

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function md(text) {
  let out = escapeHtml(text);
  out = out.replace(/```(?:\w+)?\n?([\s\S]*?)```/g, (m, code) => '<pre><button class="cp" type="button">کپی</button><code>' + code.trim() + '</code></pre>');
  out = out.replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  return out
    .split(/(<pre>[\s\S]*?<\/pre>)/)
    .map((part) => (part.startsWith('<pre>') ? part : part.replace(/\n/g, '<br>')))
    .join('');
}

function scrollBottom() {
  chatEl.scrollTop = chatEl.scrollHeight;
}

function addMsg(role, html, extraClass = '') {
  const empty = $('#empty');
  if (empty) empty.remove();
  const node = document.createElement('div');
  node.className = 'msg ' + role + (extraClass ? ' ' + extraClass : '');
  node.innerHTML = html;
  chatEl.appendChild(node);
  scrollBottom();
  return node;
}

function renderChat() {
  chatEl.innerHTML = state.messages.length ? '' : EMPTY_HTML;
  for (const message of state.messages) {
    if (message.role === 'user') addMsg('user', md(message.content));
    else if (message.role === 'assistant' && message.content) addMsg('bot', md(message.content));
  }
  scrollBottom();
}

function setBusy(busy) {
  state.busy = busy;
  document.body.classList.toggle('busy', busy);
  sendBtn.disabled = busy;
  $('#status').textContent = busy ? 'در حال فکر کردن...' : state.wakeOn ? 'می‌گوید «روکسی ...»' : 'آماده';
}

function renderUsage() {
  const el = $('#dusage');
  if (!state.user) {
    el.textContent = '';
    return;
  }
  const limit = Number(state.usage.dailyLimit) || 0;
  const used = Number(state.usage.usedToday) || 0;
  el.textContent = limit > 0 ? 'سهم امروز: ' + used + ' از ' + limit + ' پیام' : 'سهم امروز: ' + used + ' پیام';
}

function actionHtml(action) {
  if (!action || !action.phone) return '';
  const phone = escapeHtml(String(action.phone).replace(/[^\d+]/g, ''));
  if (action.type === 'call') {
    return '<a class="act" href="tel:' + phone + '">تماس با ' + phone + '</a>';
  }
  const body = action.body ? '?body=' + encodeURIComponent(action.body) : '';
  return '<a class="act" href="sms:' + phone + body + '">باز کردن پیام برای ' + phone + '</a>';
}

/* --------------------------------- حالت‌ها -------------------------------- */

function setMode(mode, options = {}) {
  const next = MODES[mode] ? mode : 'chat';
  state.mode = next;
  lsSet('roxi_mode', next);
  inputEl.placeholder = MODES[next].ph;
  const badge = $('#modebadge');
  badge.textContent = MODES[next].n ? MODES[next].n + ' ✕' : '';
  badge.hidden = !MODES[next].n;
  document.querySelectorAll('[data-mode]').forEach((btn) => btn.classList.toggle('on', btn.dataset.mode === next));
  if (!options.silent) closeDrawer();
}

/* -------------------------------- گفتگوها -------------------------------- */

function renderChatList() {
  const list = $('#chatlist');
  list.innerHTML = '';
  if (!state.chats.length) {
    const empty = document.createElement('small');
    empty.textContent = state.user ? 'هنوز گفتگویی ذخیره نشده.' : 'برای دیدن گفتگوها وارد شوید.';
    list.append(empty);
    return;
  }
  for (const chat of state.chats) {
    const row = document.createElement('div');
    row.className = 'crow';

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'ctitle';
    let when = '';
    const stamp = chat.updated_at || chat.created_at;
    if (stamp) {
      const date = new Date(String(stamp).replace(' ', 'T') + (String(stamp).includes('Z') ? '' : 'Z'));
      if (!Number.isNaN(date.getTime())) when = ' | ' + date.toLocaleDateString('fa-IR');
    }
    open.textContent = (chat.title || 'گفتگوی بی‌نام') + when;
    open.addEventListener('click', () => openChat(chat.id));

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'cdel';
    del.textContent = 'حذف';
    del.addEventListener('click', (event) => {
      event.stopPropagation();
      removeChat(chat.id);
    });

    row.append(open, del);
    list.append(row);
  }
}

async function loadChats() {
  if (!state.user) {
    state.chats = [];
    renderChatList();
    return;
  }
  try {
    const data = await api('/api/chats');
    state.chats = Array.isArray(data.chats) ? data.chats : [];
  } catch {
    state.chats = [];
  }
  renderChatList();
}

async function openChat(id) {
  try {
    const data = await api('/api/chats/' + encodeURIComponent(id));
    state.currentId = id;
    state.messages = (data.messages || []).map((message) => ({ role: message.role, content: message.content }));
    if (data.chat && data.chat.mode) setMode(data.chat.mode, { silent: true });
    renderChat();
    closeDrawer();
  } catch (error) {
    addMsg('bot', escapeHtml(error.message), 'err');
  }
}

function newChat() {
  state.currentId = null;
  state.messages = [];
  renderChat();
  closeDrawer();
}

async function removeChat(id) {
  try {
    await api('/api/chats/' + encodeURIComponent(id), { method: 'DELETE' });
    if (state.currentId === id) newChat();
    await loadChats();
  } catch (error) {
    addMsg('bot', escapeHtml(error.message), 'err');
  }
}

/* ---------------------------------- پرسش ---------------------------------- */

async function ask(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return;
  if (!state.user) {
    openLogin();
    return;
  }
  if (state.busy) return;

  addMsg('user', md(text));
  state.messages.push({ role: 'user', content: text });
  const placeholder = addMsg('bot', DOTS);
  setBusy(true);

  try {
    const payload = { text, mode: state.mode };
    if (state.currentId) payload.chatId = state.currentId;
    const data = await api('/api/chat', { method: 'POST', body: payload });

    state.currentId = data.chatId || state.currentId;
    const reply = data.reply || 'آماده‌ام.';
    state.messages.push({ role: 'assistant', content: reply });
    placeholder.innerHTML = md(reply) + (Array.isArray(data.actions) ? data.actions.map(actionHtml).join('') : '');
    state.usage = { usedToday: data.usedToday, dailyLimit: data.dailyLimit };
    renderUsage();
    loadChats();
    if (lsGet('roxi_speak', '0') === '1') speak(reply);
  } catch (error) {
    state.messages.pop();
    placeholder.className = 'msg bot err';
    placeholder.textContent = error.message;
  } finally {
    setBusy(false);
    scrollBottom();
    if (state.wakeOn && !(window.speechSynthesis && window.speechSynthesis.speaking)) startRec(false);
  }
}

/* ---------------------------------- صدا ----------------------------------- */

function speak(text) {
  if (!window.speechSynthesis) return;
  stopRec();
  window.speechSynthesis.cancel();
  const clean = String(text)
    .replace(/```[\s\S]*?```/g, ' کد ')
    .replace(/[*`#_]/g, '');
  const utterance = new SpeechSynthesisUtterance(clean);
  const wanted = lsGet('roxi_voice', '');
  const voice = window.speechSynthesis.getVoices().find((item) => item.name === wanted);
  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang;
  } else {
    utterance.lang = 'fa-IR';
  }
  utterance.pitch = parseFloat(lsGet('roxi_pitch', '0.7')) || 0.7;
  utterance.onend = () => {
    if (state.wakeOn) startRec(false);
  };
  window.speechSynthesis.speak(utterance);
}

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const WAKE = /روکسی|روكسي|رکسی|راکسی|روکسه|roxi|roxy|rocksy/i;
let recognition = null;

function stopRec() {
  if (recognition) {
    recognition.onend = null;
    try {
      recognition.stop();
    } catch {
      /* بی‌اهمیت */
    }
    recognition = null;
  }
  $('#mic').classList.remove('on');
}

function startRec(oneShot) {
  if (!SR) {
    addMsg('bot', 'این مرورگر تشخیص صدا ندارد. از Chrome استفاده کنید.', 'err');
    state.wakeOn = false;
    syncWake();
    return;
  }
  stopRec();
  recognition = new SR();
  recognition.lang = 'fa-IR';
  recognition.continuous = false;
  recognition.interimResults = false;
  if (oneShot) $('#mic').classList.add('on');

  recognition.onresult = (event) => {
    const said = String(event.results[0][0].transcript || '').trim();
    if (oneShot) {
      ask(said);
      return;
    }
    if (!WAKE.test(said)) return;
    const command = said.replace(WAKE, '').replace(/^[\s،,.!؟?]+/, '').trim();
    if (command.length > 2) ask(command);
    else {
      addMsg('bot', 'جانم؟');
      startRec(true);
    }
  };

  recognition.onerror = (event) => {
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      state.wakeOn = false;
      syncWake();
      stopRec();
      addMsg('bot', 'اجازه‌ی میکروفون داده نشده. در مرورگر میکروفون را مجاز کنید.', 'err');
    }
  };

  recognition.onend = () => {
    $('#mic').classList.remove('on');
    if (state.wakeOn && !oneShot && !state.busy) setTimeout(() => startRec(false), 250);
  };

  try {
    recognition.start();
  } catch {
    /* شروع دوباره */
  }
}

function syncWake() {
  const button = $('#wake');
  button.classList.toggle('on', state.wakeOn);
  button.textContent = state.wakeOn ? 'روکسی: روشن' : 'روکسی: خاموش';
  $('#status').textContent = state.busy ? 'در حال فکر کردن...' : state.wakeOn ? 'می‌گوید «روکسی ...»' : 'آماده';
}

/* ------------------------------ ورود / حساب ------------------------------- */

const toLatin = (value) =>
  String(value).replace(/[۰-۹٠-٩]/g, (digit) => {
    let index = '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit);
    if (index < 0) index = '٠١٢٣٤٥٦٧٨٩'.indexOf(digit);
    return String(index);
  });

function normPhone(value) {
  let digits = toLatin(value).replace(/\D/g, '');
  if (digits.startsWith('98')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = digits.slice(1);
  return /^9\d{9}$/.test(digits) ? '0' + digits : '';
}

const loginError = (message) => {
  $('#lerr').textContent = message || '';
};

function openLogin() {
  $('#login').hidden = false;
  $('#lform1').hidden = false;
  $('#lform2').hidden = true;
  $('#ldev').hidden = true;
  loginError('');
}

function startResendTimer(seconds) {
  const button = $('#lresend');
  let remaining = Math.max(1, Math.round(Number(seconds) || 120));
  clearInterval(state.resendTimer);
  button.disabled = true;
  button.textContent = 'ارسال مجدد (' + remaining + ')';
  state.resendTimer = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearInterval(state.resendTimer);
      button.disabled = false;
      button.textContent = 'ارسال مجدد';
    } else {
      button.textContent = 'ارسال مجدد (' + remaining + ')';
    }
  }, 1000);
}

async function requestCode() {
  if (!state.pendingLogin) return;
  const { name, phone } = state.pendingLogin;
  $('#lsend').disabled = true;
  loginError('');
  try {
    const data = await api('/api/auth/request-code', { method: 'POST', body: { name, phone } });
    $('#lform1').hidden = true;
    $('#lform2').hidden = false;
    $('#lmsg').textContent = 'کد ۶ رقمی به ' + phone + ' فرستاده شد.';
    const dev = $('#ldev');
    if (data.dev && data.devCode) {
      dev.hidden = false;
      dev.textContent = 'کد تست: ' + data.devCode;
    } else {
      dev.hidden = true;
      dev.textContent = '';
    }
    startResendTimer(data.resendIn || 120);
    $('#lcode').value = '';
    $('#lcode').focus();
  } catch (error) {
    loginError(error.message);
    if (error.data && error.data.retryAfter) startResendTimer(error.data.retryAfter);
  } finally {
    $('#lsend').disabled = false;
  }
}

/* -------------------------------- تنظیمات -------------------------------- */

function contactsToText() {
  return state.contacts.map((contact) => contact.name + '=' + contact.phone).join('\n');
}

function textToContacts(text) {
  const list = [];
  String(text || '')
    .split('\n')
    .forEach((line) => {
      const index = line.indexOf('=');
      if (index <= 0) return;
      const name = line.slice(0, index).trim();
      const phone = line.slice(index + 1).trim();
      if (name && phone) list.push({ name, phone });
    });
  return list;
}

async function loadSettingsData() {
  if (!state.user) return;
  try {
    const [memories, contacts] = await Promise.all([api('/api/memories'), api('/api/contacts')]);
    state.memories = Array.isArray(memories.memories) ? memories.memories : [];
    state.contacts = Array.isArray(contacts.contacts) ? contacts.contacts : [];
  } catch {
    state.memories = state.memories || [];
    state.contacts = state.contacts || [];
  }
}

function loadVoices() {
  if (!window.speechSynthesis) return;
  const current = lsGet('roxi_voice', '');
  const voices = window.speechSynthesis
    .getVoices()
    .slice()
    .sort((a, b) => Number(b.lang.startsWith('fa')) - Number(a.lang.startsWith('fa')));
  $('#voice').innerHTML =
    '<option value="">پیش‌فرض</option>' +
    voices
      .map((voice) => '<option value="' + escapeHtml(voice.name) + '"' + (voice.name === current ? ' selected' : '') + '>' + escapeHtml(voice.name + ' (' + voice.lang + ')') + '</option>')
      .join('');
}

function openSettings() {
  $('#contacts').value = contactsToText();
  $('#memory').value = state.memories.join('\n');
  $('#pitch').value = lsGet('roxi_pitch', '0.7');
  $('#speakall').checked = lsGet('roxi_speak', '0') === '1';
  $('#testout').textContent = state.aiConfigured ? '' : 'کلید هوش مصنوعی روی سرور تنظیم نشده است.';
  loadVoices();
  dlg.showModal();
}

async function saveSettings() {
  lsSet('roxi_voice', $('#voice').value);
  lsSet('roxi_pitch', $('#pitch').value);
  lsSet('roxi_speak', $('#speakall').checked ? '1' : '0');
  if (!state.user) return;
  const memories = $('#memory')
    .value.split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const contacts = textToContacts($('#contacts').value);
  try {
    const [memoriesResult, contactsResult] = await Promise.all([
      api('/api/memories', { method: 'PUT', body: { memories } }),
      api('/api/contacts', { method: 'PUT', body: { contacts } }),
    ]);
    state.memories = Array.isArray(memoriesResult.memories) ? memoriesResult.memories : memories;
    state.contacts = Array.isArray(contactsResult.contacts) ? contactsResult.contacts : contacts;
    $('#status').textContent = 'ذخیره شد ✓';
    setTimeout(() => syncWake(), 1800);
  } catch (error) {
    $('#testout').textContent = '✗ ' + error.message;
    return;
  }
}

/* ---------------------------------- منو ----------------------------------- */

function openDrawer() {
  renderChatList();
  $('#drawer').classList.add('open');
  $('#scrim').classList.add('open');
}

function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#scrim').classList.remove('open');
}

/* --------------------------------- شروع ----------------------------------- */

async function boot() {
  setMode(lsGet('roxi_mode', 'chat'), { silent: true });
  try {
    const data = await api('/api/auth/me');
    state.user = data.user;
    state.usage = { usedToday: data.usedToday, dailyLimit: data.dailyLimit };
    state.aiConfigured = Boolean(data.aiConfigured);
    $('#login').hidden = true;
    $('#duser').textContent = (state.user.name || 'کاربر') + ' | ' + state.user.phone;
    renderUsage();
    await Promise.all([loadChats(), loadSettingsData()]);
    renderChat();
  } catch (error) {
    state.user = null;
    openLogin();
    if (error.status && error.status !== 401) loginError(error.message);
    renderChatList();
    renderChat();
  }
}

$('#form').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = inputEl.value.trim();
  if (!text || state.busy) return;
  inputEl.value = '';
  inputEl.style.height = 'auto';
  ask(text);
});

inputEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('#form').requestSubmit();
  }
});

inputEl.addEventListener('input', () => {
  inputEl.style.height = 'auto';
  inputEl.style.height = inputEl.scrollHeight + 'px';
});

chatEl.addEventListener('click', (event) => {
  const chip = event.target.closest('.chip');
  if (chip) ask(chip.textContent);
  const copy = event.target.closest('.cp');
  if (copy) {
    const code = copy.nextElementSibling;
    try {
      navigator.clipboard.writeText(code ? code.textContent : '');
    } catch {
      /* بی‌اهمیت */
    }
    copy.textContent = 'کپی شد';
    setTimeout(() => {
      copy.textContent = 'کپی';
    }, 1500);
  }
});

$('#mic').addEventListener('click', () => {
  if (recognition && $('#mic').classList.contains('on')) stopRec();
  else startRec(true);
});

$('#wake').addEventListener('click', () => {
  state.wakeOn = !state.wakeOn;
  syncWake();
  if (state.wakeOn) startRec(false);
  else stopRec();
});

$('#gear').addEventListener('click', openSettings);
$('#dx').addEventListener('click', () => dlg.close());
$('#cancel').addEventListener('click', () => dlg.close());
dlg.addEventListener('click', (event) => { if (event.target === dlg) dlg.close(); });
$('#save').addEventListener('click', async () => {
  await saveSettings();
  dlg.close();
});

$('#test').addEventListener('click', async () => {
  const out = $('#testout');
  out.textContent = 'در حال تست...';
  try {
    const result = await api('/api/ai/test', { method: 'POST', body: {} });
    out.textContent = result && result.ok === false ? '✗ ' + (result.error || 'اتصال برقرار نشد') : '✓ اتصال هوش مصنوعی برقرار است';
  } catch (error) {
    out.textContent = '✗ ' + error.message;
  }
});

$('#menu').addEventListener('click', openDrawer);
$('#dclose').addEventListener('click', closeDrawer);
$('#scrim').addEventListener('click', closeDrawer);
$('#clear').addEventListener('click', newChat);
$('#dsettings').addEventListener('click', () => {
  closeDrawer();
  openSettings();
});
$('#modebadge').addEventListener('click', () => setMode('chat'));
document.querySelectorAll('[data-mode]').forEach((button) => {
  button.addEventListener('click', () => {
    setMode(button.dataset.mode);
    inputEl.focus();
  });
});

$('#dlogout').addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method: 'POST', body: {} });
  } catch {
    /* نشست از قبل بسته شده */
  }
  location.reload();
});

$('#ddelete').addEventListener('click', async () => {
  const confirmed = window.confirm('همه‌ی گفتگوها، حافظه و مخاطبین این حساب برای همیشه پاک می‌شود. ادامه می‌دهید؟');
  if (!confirmed) return;
  try {
    await api('/api/account', { method: 'DELETE' });
  } catch (error) {
    addMsg('bot', escapeHtml(error.message), 'err');
    return;
  }
  location.reload();
});

$('#lform1').addEventListener('submit', async (event) => {
  event.preventDefault();
  loginError('');
  const name = $('#lname').value.trim();
  const phone = normPhone($('#lphone').value);
  if (!name) {
    loginError('نام را وارد کنید.');
    return;
  }
  if (!phone) {
    loginError('شماره موبایل معتبر نیست. نمونه: 09123456789');
    return;
  }
  state.pendingLogin = { name, phone };
  await requestCode();
});

$('#lform2').addEventListener('submit', async (event) => {
  event.preventDefault();
  loginError('');
  const code = toLatin($('#lcode').value).replace(/\D/g, '');
  if (code.length !== 6) {
    loginError('کد باید ۶ رقم باشد.');
    return;
  }
  const button = $('#lform2 button[type="submit"]');
  button.disabled = true;
  try {
    await api('/api/auth/verify', {
      method: 'POST',
      body: { phone: state.pendingLogin ? state.pendingLogin.phone : '', code, name: state.pendingLogin ? state.pendingLogin.name : '' },
    });
    location.reload();
  } catch (error) {
    loginError(error.message);
    button.disabled = false;
  }
});

$('#lresend').addEventListener('click', requestCode);
$('#lchange').addEventListener('click', () => {
  clearInterval(state.resendTimer);
  $('#lform2').hidden = true;
  $('#lform1').hidden = false;
  loginError('');
});

if (window.speechSynthesis) window.speechSynthesis.onvoiceschanged = loadVoices;

let installPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  $('#dinstall').hidden = false;
});
$('#dinstall').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  try {
    await installPrompt.userChoice;
  } catch {
    /* کاربر لغو کرد */
  }
  installPrompt = null;
  $('#dinstall').hidden = true;
});

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

boot();
