'use strict';

/**
 * Auth for Its2Pawan AI Builder: scrypt password hashing, opaque session
 * tokens stored in db.sessions, httpOnly cookie, and auto-created guest
 * users so guest mode works without signing up.
 */

const crypto = require('crypto');
const { db, saveDB, newId } = require('./store');

const COOKIE_NAME = 'session';
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days
const GUEST_CREDITS = 100;

/** hashPassword(pw) -> 'salt:hash' (scrypt, hex). */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

/** verifyPassword(pw, stored) -> boolean. Safe against malformed input. */
function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const sep = stored.indexOf(':');
  if (sep <= 0) return false;
  const salt = stored.slice(0, sep);
  const expectedHex = stored.slice(sep + 1);
  let expected;
  let actual;
  try {
    expected = Buffer.from(expectedHex, 'hex');
    if (expected.length === 0) return false;
    actual = crypto.scryptSync(String(password), salt, expected.length);
  } catch (_) {
    return false;
  }
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function parseCookies(req) {
  const header = (req && req.headers && req.headers.cookie) || '';
  const out = {};
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch (_) {
      out[name] = part.slice(eq + 1).trim();
    }
  }
  return out;
}

function sessionCookieValue(token, maxAgeSeconds) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (process.env.NODE_ENV === 'production') parts.push('Secure');
  return parts.join('; ');
}

/** Create a session for userId and set the httpOnly cookie on res. Returns the token. */
function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[token] = { userId, createdAt: new Date().toISOString() };
  saveDB();
  if (res && typeof res.setHeader === 'function') {
    res.setHeader('Set-Cookie', sessionCookieValue(token, SESSION_MAX_AGE_SECONDS));
  }
  return token;
}

/** Drop the request's session (if any) and expire the cookie. */
function clearSession(req, res) {
  // Tolerate clearSession(res) as well as clearSession(req, res).
  if (!res && req && typeof req.setHeader === 'function') {
    res = req;
    req = null;
  }
  const token = req ? parseCookies(req)[COOKIE_NAME] : null;
  if (token && db.sessions[token]) {
    delete db.sessions[token];
    saveDB();
  }
  if (res && typeof res.setHeader === 'function') {
    res.setHeader('Set-Cookie', sessionCookieValue('', 0));
  }
}

function uniqueGuestUsername() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const name = `guest-${crypto.randomBytes(2).toString('hex')}`;
    const taken = db.users.some(
      (u) => u.username && u.username.toLowerCase() === name.toLowerCase()
    );
    if (!taken) return name;
  }
  return `guest-${crypto.randomBytes(4).toString('hex')}`;
}

function createGuestUser() {
  const user = {
    id: newId(),
    username: uniqueGuestUsername(),
    passwordHash: null,
    credits: GUEST_CREDITS,
    plan: 'free',
    guest: true,
    createdAt: new Date().toISOString(),
  };
  db.users.push(user);
  saveDB();
  return user;
}

/**
 * currentUser(req, res) -> internal user record.
 * Resolves the session cookie; when there is no valid session a guest user
 * (guest-xxxx, 100 credits, free plan) is created and its session cookie is
 * set on res, so guest mode always works.
 */
function currentUser(req, res) {
  const token = parseCookies(req)[COOKIE_NAME];
  const session = token ? db.sessions[token] : null;
  if (session) {
    const user = db.users.find((u) => u.id === session.userId);
    if (user) return user;
    delete db.sessions[token];
    saveDB();
  }
  const guest = createGuestUser();
  createSession(res, guest.id);
  return guest;
}

/** Shape safe to send to the client. */
function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    credits: user.credits,
    plan: user.plan || 'free',
    guest: Boolean(user.guest),
  };
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSession,
  clearSession,
  currentUser,
  publicUser,
  COOKIE_NAME,
  GUEST_CREDITS,
};
