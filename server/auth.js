'use strict';
/** نشست امن (JWT HS256 در کوکی HttpOnly) + هش کد یک‌بارمصرف */
const crypto = require('node:crypto');
const config = require('./config');
const db = require('./db');

const b64 = (value) => Buffer.from(value).toString('base64url');
const nowSec = () => Math.floor(Date.now() / 1000);

function signSession(user) {
  const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64(
    JSON.stringify({
      sub: user.id,
      v: user.token_version,
      iat: nowSec(),
      exp: nowSec() + config.sessionDays * 24 * 60 * 60,
    }),
  );
  const data = `${header}.${payload}`;
  const signature = crypto.createHmac('sha256', config.sessionSecret).update(data).digest('base64url');
  return `${data}.${signature}`;
}

function verifySession(token) {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  const expected = crypto.createHmac('sha256', config.sessionSecret).update(`${header}.${payload}`).digest();
  let given;
  try {
    given = Buffer.from(signature, 'base64url');
  } catch {
    return null;
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!claims || typeof claims.sub !== 'string') return null;
  if (!Number.isFinite(claims.exp) || claims.exp * 1000 < Date.now()) return null;
  return claims;
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

function isSecureRequest(req) {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return proto === 'https';
}

function cookieAttributes(req) {
  const attrs = ['Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (isSecureRequest(req) || (config.isProduction && config.forceHttps)) attrs.push('Secure');
  return attrs;
}

function setSessionCookie(req, res, user) {
  const token = signSession(user);
  res.setHeader('Set-Cookie', [
    `${config.cookieName}=${encodeURIComponent(token)}; ${cookieAttributes(req).join('; ')}; Max-Age=${config.sessionDays * 24 * 60 * 60}`,
  ]);
}

function clearSessionCookie(req, res) {
  res.setHeader('Set-Cookie', [
    `${config.cookieName}=; ${cookieAttributes(req).join('; ')}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`,
  ]);
}

/** کاربر جاری از روی کوکی؛ اگر نشست معتبر نباشد null. */
function currentUser(req) {
  const token = parseCookies(req.headers.cookie)[config.cookieName];
  const claims = verifySession(token);
  if (!claims) return null;
  const user = db.getUserById(claims.sub);
  if (!user) return null;
  if (Number(claims.v) !== Number(user.token_version)) return null;
  return user;
}

function requireAuth(req, res, next) {
  const user = currentUser(req);
  if (!user) {
    return res.status(401).json({ error: 'برای ادامه باید وارد حساب خود شوید.', code: 'unauthenticated' });
  }
  req.user = user;
  next();
}

function clientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || '').slice(0, 60);
}

function generateOtpCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

function hashOtpCode(phone, code) {
  const pepper = config.otpPepper || config.sessionSecret;
  return crypto.createHmac('sha256', pepper).update(`${phone}:${code}`).digest('hex');
}

function safeEqualHex(a, b) {
  const bufA = Buffer.from(String(a), 'hex');
  const bufB = Buffer.from(String(b), 'hex');
  return bufA.length === bufB.length && bufA.length > 0 && crypto.timingSafeEqual(bufA, bufB);
}

module.exports = {
  signSession,
  verifySession,
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
  currentUser,
  requireAuth,
  clientIp,
  generateOtpCode,
  hashOtpCode,
  safeEqualHex,
  isSecureRequest,
};
