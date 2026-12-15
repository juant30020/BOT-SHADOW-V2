'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { SlidingWindowLimiter, parseCookies } = require('./security');

const COOKIE_NAME = 'shadow_cc_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MIN_PASSWORD_LEN = 8;
const MAX_PASSWORD_LEN = 128;
const TRIVIAL_PASSWORDS = new Set(['12345678', 'password', 'admin123', 'shadow123', 'qwertyui']);

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return { salt, hash: derived.toString('hex') };
}

function verifyPasswordHash(password, salt, expectedHex) {
  if (!password || !salt || !expectedHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function validateNewPassword(password) {
  const value = String(password || '');
  if (value.length < MIN_PASSWORD_LEN || value.length > MAX_PASSWORD_LEN) {
    return `La contraseña debe tener entre ${MIN_PASSWORD_LEN} y ${MAX_PASSWORD_LEN} caracteres.`;
  }
  if (TRIVIAL_PASSWORDS.has(value.toLowerCase())) {
    return 'La contraseña es demasiado predecible. Elige una más segura.';
  }
  return null;
}

function constantTimeMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function createAuthService(db, {
  now = () => Date.now(),
  env = process.env,
  bootstrapPasswordFile = path.join(__dirname, '..', 'data', '.panel-initial-password'),
  sessionTtlMs = SESSION_TTL_MS,
  loginMaxAttempts = 5,
  loginWindowMs = 5 * 60 * 1000,
  loginBlockMs = 5 * 60 * 1000,
} = {}) {
  const loginLimiter = new SlidingWindowLimiter({
    maxAttempts: loginMaxAttempts,
    windowMs: loginWindowMs,
    blockMs: loginBlockMs,
    now,
  });

  function ensureInitialized() {
    if (db.hasAuthUser()) return { created: false };
    const fromEnv = typeof env.SHADOW_PANEL_PASSWORD === 'string' ? env.SHADOW_PANEL_PASSWORD.trim() : '';
    const useEnv = fromEnv && !validateNewPassword(fromEnv);
    const initial = useEnv ? fromEnv : crypto.randomBytes(15).toString('base64url');
    const { salt, hash } = hashPassword(initial);
    db.upsertAuthUser({
      username: 'owner',
      passwordHash: hash,
      passwordSalt: salt,
      mustChange: !useEnv,
    });
    if (!useEnv && bootstrapPasswordFile) {
      fs.mkdirSync(path.dirname(bootstrapPasswordFile), { recursive: true });
      fs.writeFileSync(bootstrapPasswordFile, `${initial}\n`, { mode: 0o600 });
    }
    return { created: true, mustChange: !useEnv };
  }

  function clientIp(req) {
    return String(req?.socket?.remoteAddress || 'unknown');
  }

  function setPassword(newPassword, { username = 'owner', mustChange = false, actorIp = null } = {}) {
    const err = validateNewPassword(newPassword);
    if (err) return { ok: false, status: 400, error: err };
    const { salt, hash } = hashPassword(newPassword);
    db.upsertAuthUser({ username, passwordHash: hash, passwordSalt: salt, mustChange });
    db.revokeAllSessions(username);
    if (bootstrapPasswordFile && fs.existsSync(bootstrapPasswordFile)) {
      try { fs.unlinkSync(bootstrapPasswordFile); } catch {}
    }
    db.recordAudit({ actor: username, action: 'password_updated', target: 'cc_auth', ip: actorIp });
    return { ok: true };
  }

  function login({ username = 'owner', password, ip = 'local', userAgent = '' } = {}) {
    ensureInitialized();
    const limit = loginLimiter.check(ip, false);
    if (!limit.allowed) {
      return {
        ok: false,
        status: 429,
        retryAfterSec: limit.retryAfterSec,
        error: `Demasiados intentos fallidos. Espera ${limit.retryAfterSec} s.`,
      };
    }

    const user = db.getAuthUser(username);
    if (!user || !verifyPasswordHash(password, user.password_salt, user.password_hash)) {
      const nextLimit = loginLimiter.recordFailure(ip);
      db.recordAudit({
        actor: username,
        action: 'login_failed',
        target: 'cc_auth',
        details: { blocked: !nextLimit.allowed },
        ip,
      });
      if (!nextLimit.allowed) {
        return {
          ok: false,
          status: 429,
          retryAfterSec: nextLimit.retryAfterSec,
          error: `Demasiados intentos fallidos. Espera ${nextLimit.retryAfterSec} s.`,
        };
      }
      return { ok: false, status: 401, error: 'Credenciales inválidas.' };
    }

    loginLimiter.reset(ip);
    db.purgeExpiredSessions();
    const rawToken = crypto.randomBytes(32).toString('hex');
    const csrfToken = crypto.randomBytes(24).toString('hex');
    const sessionId = crypto.randomUUID();
    const expiresAt = now() + sessionTtlMs;
    const session = db.createSession({
      id: sessionId,
      tokenHash: hashToken(rawToken),
      csrfToken,
      username: user.username,
      ip,
      userAgent,
      expiresAt,
    });
    db.recordAudit({ actor: user.username, action: 'login_success', target: sessionId, ip });
    return {
      ok: true,
      token: rawToken,
      csrfToken,
      mustChange: Boolean(user.must_change),
      session,
      cookie: `${COOKIE_NAME}=${encodeURIComponent(rawToken)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(sessionTtlMs / 1000)}`,
    };
  }

  function authenticateRequest(req) {
    const cookies = parseCookies(req?.headers?.cookie);
    const token = cookies[COOKIE_NAME];
    if (!token || typeof token !== 'string' || token.length < 32) return null;
    const session = db.getSessionByTokenHash(hashToken(token));
    if (!session) return null;
    if (Number(session.expires_at) <= now()) {
      db.revokeSession(session.id);
      return null;
    }
    db.touchSession(session.id);
    const user = db.getAuthUser(session.username);
    return {
      id: session.id,
      username: session.username,
      csrfToken: session.csrf_token,
      expiresAt: session.expires_at,
      mustChange: Boolean(user?.must_change),
    };
  }

  function verifyCsrf(req, session) {
    const method = String(req?.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
    const headerToken = req?.headers?.['x-csrf-token'];
    return constantTimeMatch(String(headerToken || ''), String(session?.csrfToken || ''));
  }

  function logout(session, ip = 'local') {
    if (!session?.id) return;
    db.revokeSession(session.id);
    db.recordAudit({ actor: session.username || 'owner', action: 'logout', target: session.id, ip });
  }

  return {
    COOKIE_NAME,
    ensureInitialized,
    setPassword,
    login,
    authenticateRequest,
    verifyCsrf,
    logout,
    clientIp,
    clearCookieHeader: `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`,
    verifyUserPassword(username, password) {
      const user = db.getAuthUser(username);
      return !!user && verifyPasswordHash(password, user.password_salt, user.password_hash);
    },
  };
}

module.exports = {
  COOKIE_NAME,
  createAuthService,
  hashPassword,
  hashToken,
  validateNewPassword,
  verifyPasswordHash,
};
