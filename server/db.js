'use strict';
/**
 * لایه‌ی داده — SQLite (درایور WASM، بدون نیاز به کامپایل بومی).
 * فایل پایگاه‌داده در DATA_DIR/roxi.db ساخته می‌شود.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Database } = require('node-sqlite3-wasm');
const config = require('./config');

fs.mkdirSync(config.dataDir, { recursive: true });
const dbFile = path.join(config.dataDir, 'roxi.db');
const db = new Database(dbFile);

db.exec('PRAGMA foreign_keys = ON;');
try {
  db.exec('PRAGMA journal_mode = WAL;');
} catch {
  /* برخی فایل‌سیستم‌ها WAL را پشتیبانی نمی‌کنند؛ حالت پیش‌فرض هم درست کار می‌کند. */
}

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL DEFAULT '',
  phone         TEXT NOT NULL UNIQUE,
  token_version INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER
);

CREATE TABLE IF NOT EXISTS otp_codes (
  id         TEXT PRIMARY KEY,
  phone      TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  consumed   INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS otp_sends (
  id         TEXT PRIMARY KEY,
  phone      TEXT NOT NULL,
  ip         TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chats (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL DEFAULT '',
  mode       TEXT NOT NULL DEFAULT 'chat',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id    TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL,
  content    TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memories (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fact       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS contacts (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  phone      TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_daily (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day     TEXT NOT NULL,
  count   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

CREATE INDEX IF NOT EXISTS idx_otp_phone   ON otp_codes(phone, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sends_phone ON otp_sends(phone, created_at);
CREATE INDEX IF NOT EXISTS idx_sends_ip    ON otp_sends(ip, created_at);
CREATE INDEX IF NOT EXISTS idx_chats_user  ON chats(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_msgs_chat   ON messages(chat_id, id);
CREATE INDEX IF NOT EXISTS idx_mem_user    ON memories(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_con_user    ON contacts(user_id, created_at);
`);

const now = () => Date.now();
const newId = () => crypto.randomUUID();

const all = (sql, params = []) => db.all(sql, params);
const get = (sql, params = []) => db.get(sql, params);
const run = (sql, params = []) => db.run(sql, params);

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw error;
  }
}

/* ---------------------------------- users --------------------------------- */

function findUserByPhone(phone) {
  return get('SELECT * FROM users WHERE phone = ?', [phone]) || null;
}

function getUserById(id) {
  return get('SELECT * FROM users WHERE id = ?', [id]) || null;
}

function createUser({ name, phone }) {
  const id = newId();
  const ts = now();
  run('INSERT INTO users (id, name, phone, token_version, created_at, last_login_at) VALUES (?, ?, ?, 1, ?, ?)', [
    id,
    name,
    phone,
    ts,
    ts,
  ]);
  return getUserById(id);
}

function touchUser(userId, name) {
  if (name) run('UPDATE users SET last_login_at = ?, name = ? WHERE id = ?', [now(), name, userId]);
  else run('UPDATE users SET last_login_at = ? WHERE id = ?', [now(), userId]);
}

function bumpTokenVersion(userId) {
  run('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [userId]);
}

function deleteUser(userId) {
  tx(() => {
    run('DELETE FROM messages WHERE user_id = ?', [userId]);
    run('DELETE FROM chats WHERE user_id = ?', [userId]);
    run('DELETE FROM memories WHERE user_id = ?', [userId]);
    run('DELETE FROM contacts WHERE user_id = ?', [userId]);
    run('DELETE FROM usage_daily WHERE user_id = ?', [userId]);
    run('DELETE FROM users WHERE id = ?', [userId]);
  });
}

/* ----------------------------------- otp ---------------------------------- */

function countOtpSends({ phone, ip, since }) {
  if (phone) {
    const row = get('SELECT COUNT(*) AS c FROM otp_sends WHERE phone = ? AND created_at >= ?', [phone, since]);
    return row ? row.c : 0;
  }
  if (ip) {
    const row = get('SELECT COUNT(*) AS c FROM otp_sends WHERE ip = ? AND created_at >= ?', [ip, since]);
    return row ? row.c : 0;
  }
  return 0;
}

function lastOtpSendAt(phone) {
  const row = get('SELECT created_at FROM otp_sends WHERE phone = ? ORDER BY created_at DESC LIMIT 1', [phone]);
  return row ? row.created_at : 0;
}

function insertOtp({ phone, name, codeHash, expiresAt }) {
  const id = newId();
  run('INSERT INTO otp_codes (id, phone, name, code_hash, attempts, consumed, expires_at, created_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)', [
    id,
    phone,
    name || '',
    codeHash,
    expiresAt,
    now(),
  ]);
  return id;
}

function logOtpSend({ phone, ip }) {
  run('INSERT INTO otp_sends (id, phone, ip, created_at) VALUES (?, ?, ?, ?)', [newId(), phone, ip || '', now()]);
}

function latestOtp(phone) {
  return get('SELECT * FROM otp_codes WHERE phone = ? AND consumed = 0 ORDER BY created_at DESC LIMIT 1', [phone]) || null;
}

function bumpOtpAttempt(id) {
  run('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?', [id]);
  const row = get('SELECT attempts FROM otp_codes WHERE id = ?', [id]);
  return row ? row.attempts : 0;
}

function consumeOtp(id) {
  run('UPDATE otp_codes SET consumed = 1 WHERE id = ?', [id]);
}

function purgeExpiredOtp() {
  run('DELETE FROM otp_codes WHERE expires_at < ?', [now() - 60 * 60 * 1000]);
  run('DELETE FROM otp_sends WHERE created_at < ?', [now() - 24 * 60 * 60 * 1000]);
}

/* ---------------------------------- chats --------------------------------- */

function listChats(userId) {
  return all('SELECT id, title, mode, created_at, updated_at FROM chats WHERE user_id = ? ORDER BY updated_at DESC LIMIT 40', [
    userId,
  ]);
}

function getChat(userId, chatId) {
  return get('SELECT * FROM chats WHERE id = ? AND user_id = ?', [chatId, userId]) || null;
}

function createChat(userId, mode = 'chat') {
  const id = newId();
  const ts = now();
  run('INSERT INTO chats (id, user_id, title, mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [
    id,
    userId,
    '',
    mode,
    ts,
    ts,
  ]);
  return getChat(userId, id);
}

function renameChat(userId, chatId, title) {
  run('UPDATE chats SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?', [
    String(title || '').slice(0, 80),
    now(),
    chatId,
    userId,
  ]);
}

function touchChat(userId, chatId, mode) {
  if (mode) run('UPDATE chats SET updated_at = ?, mode = ? WHERE id = ? AND user_id = ?', [now(), mode, chatId, userId]);
  else run('UPDATE chats SET updated_at = ? WHERE id = ? AND user_id = ?', [now(), chatId, userId]);
}

function deleteChat(userId, chatId) {
  run('DELETE FROM messages WHERE chat_id = ? AND user_id = ?', [chatId, userId]);
  run('DELETE FROM chats WHERE id = ? AND user_id = ?', [chatId, userId]);
}

function listMessages(userId, chatId, limit = 200) {
  return all('SELECT id, role, content, created_at FROM messages WHERE chat_id = ? AND user_id = ? ORDER BY id ASC LIMIT ?', [
    chatId,
    userId,
    limit,
  ]);
}

function recentMessages(userId, chatId, limit = 24) {
  const rows = all(
    'SELECT role, content FROM messages WHERE chat_id = ? AND user_id = ? ORDER BY id DESC LIMIT ?',
    [chatId, userId, limit],
  );
  return rows.reverse();
}

function addMessage({ chatId, userId, role, content }) {
  run('INSERT INTO messages (chat_id, user_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)', [
    chatId,
    userId,
    role,
    content,
    now(),
  ]);
}

function countUserMessages(userId, chatId) {
  const row = get("SELECT COUNT(*) AS c FROM messages WHERE chat_id = ? AND user_id = ? AND role = 'user'", [chatId, userId]);
  return row ? row.c : 0;
}

/* -------------------------------- memories -------------------------------- */

function listMemories(userId) {
  return all('SELECT id, fact, created_at FROM memories WHERE user_id = ? ORDER BY created_at ASC', [userId]);
}

function addMemory(userId, fact) {
  const clean = String(fact || '').trim().slice(0, 300);
  if (!clean) return false;
  const exists = get('SELECT id FROM memories WHERE user_id = ? AND fact = ?', [userId, clean]);
  if (exists) return false;
  run('INSERT INTO memories (id, user_id, fact, created_at) VALUES (?, ?, ?, ?)', [newId(), userId, clean, now()]);
  return true;
}

function replaceMemories(userId, facts) {
  tx(() => {
    run('DELETE FROM memories WHERE user_id = ?', [userId]);
    for (const fact of facts) addMemory(userId, fact);
  });
}

/* -------------------------------- contacts -------------------------------- */

function listContacts(userId) {
  return all('SELECT id, name, phone, created_at FROM contacts WHERE user_id = ? ORDER BY created_at ASC', [userId]);
}

function replaceContacts(userId, contacts) {
  tx(() => {
    run('DELETE FROM contacts WHERE user_id = ?', [userId]);
    for (const contact of contacts) {
      run('INSERT INTO contacts (id, user_id, name, phone, created_at) VALUES (?, ?, ?, ?, ?)', [
        newId(),
        userId,
        String(contact.name).slice(0, 60),
        String(contact.phone).slice(0, 30),
        now(),
      ]);
    }
  });
}

/* ---------------------------------- usage --------------------------------- */

function usageToday(userId, day) {
  const row = get('SELECT count FROM usage_daily WHERE user_id = ? AND day = ?', [userId, day]);
  return row ? row.count : 0;
}

function bumpUsage(userId, day) {
  run(
    'INSERT INTO usage_daily (user_id, day, count) VALUES (?, ?, 1) ON CONFLICT(user_id, day) DO UPDATE SET count = count + 1',
    [userId, day],
  );
  return usageToday(userId, day);
}

module.exports = {
  dbFile,
  db,
  newId,
  now,
  findUserByPhone,
  getUserById,
  createUser,
  touchUser,
  bumpTokenVersion,
  deleteUser,
  countOtpSends,
  lastOtpSendAt,
  insertOtp,
  logOtpSend,
  latestOtp,
  bumpOtpAttempt,
  consumeOtp,
  purgeExpiredOtp,
  listChats,
  getChat,
  createChat,
  renameChat,
  touchChat,
  deleteChat,
  listMessages,
  recentMessages,
  addMessage,
  countUserMessages,
  listMemories,
  addMemory,
  replaceMemories,
  listContacts,
  replaceContacts,
  usageToday,
  bumpUsage,
};
