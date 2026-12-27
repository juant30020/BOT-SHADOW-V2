'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { PANEL_PASSWORD_FILE } = require('../config/paths');
const { SlidingWindowLimiter, parseCookies } = require('./security');
const { newSecret, otpauthUrl, verifyCode } = require('./totp');

const COOKIE_NAME = 'shadow_cc_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MIN_PASSWORD_LEN = 10;
const MAX_PASSWORD_LEN = 128;
const TRIVIAL_PASSWORDS = new Set(['1234567890', '0123456789', '1111111111', 'password123', 'contraseña', 'contraseña1', 'contrasena1', 'administrador', 'qwertyuiop', 'shadow1234', 'shadowbot1']);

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
  bootstrapPasswordFile = PANEL_PASSWORD_FILE,
  sessionTtlMs = SESSION_TTL_MS,
  loginMaxAttempts = 5,
  loginWindowMs = 5 * 60 * 1000,
  loginBlockMs = 5 * 60 * 1000,
  secureCookies = env.SHADOW_PANEL_SECURE_COOKIES === '1'
    || env.SHADOW_PANEL_REQUIRE_HTTPS === '1'
    || Boolean(env.SHADOW_PANEL_TLS_CERT),
} = {}) {
  const loginLimiter = new SlidingWindowLimiter({
    maxAttempts: loginMaxAttempts,
    windowMs: loginWindowMs,
    blockMs: loginBlockMs,
    now,
  });

  // Freno común a todos los intentos remotos: rotar de IP no da más oportunidades.
  const remoteLimiter = new SlidingWindowLimiter({ maxAttempts: 40, windowMs: 15 * 60_000, blockMs: 15 * 60_000, now });
  const resetFile = bootstrapPasswordFile ? path.join(path.dirname(bootstrapPasswordFile), '.panel-reset') : null;
  let pendingTotp = null;

  /** Recuperación desde el equipo: `shadow-cli panel-reset` deja este archivo y se aplica al arrancar. */
  function applyLocalReset() {
    if (!resetFile || !fs.existsSync(resetFile)) return;
    fs.unlinkSync(resetFile);
    const initial = crypto.randomBytes(15).toString('base64url');
    setPassword(initial, { mustChange: true });
    db.setSetting('_totp', null);
    fs.writeFileSync(bootstrapPasswordFile, `${initial}\n`, { mode: 0o600 });
    db.recordAudit({ action: 'password_reset_local', target: 'cc_auth' });
  }

  const totp = () => db.getSetting('_totp') || null;

  function checkSecondFactor(code) {
    const saved = totp();
    if (!saved) return { ok: true };
    if (!String(code || '').trim()) return { ok: false, missing: true };
    const step = verifyCode(saved.secret, code, { now: now(), lastStep: saved.lastStep || 0 });
    if (step) {
      db.setSetting('_totp', { ...saved, lastStep: step });
      return { ok: true };
    }
    const recovery = hashToken(String(code).trim().toLowerCase());
    if (saved.recovery?.includes(recovery)) {
      db.setSetting('_totp', { ...saved, recovery: saved.recovery.filter(item => item !== recovery) });
      return { ok: true, usedRecovery: true };
    }
    return { ok: false };
  }

  function beginTotp() {
    pendingTotp = { secret: newSecret(), at: now() };
    return { secret: pendingTotp.secret, url: otpauthUrl(pendingTotp.secret) };
  }

  function confirmTotp(code) {
    if (!pendingTotp || now() - pendingTotp.at > 10 * 60_000) return { ok: false, error: 'La configuración venció. Vuelve a empezar.' };
    const step = verifyCode(pendingTotp.secret, code, { now: now() });
    if (!step) return { ok: false, error: 'El código no coincide. Revisa que la hora del teléfono sea automática.' };
    const codes = Array.from({ length: 8 }, () => crypto.randomBytes(5).toString('hex'));
    db.setSetting('_totp', { secret: pendingTotp.secret, lastStep: step, recovery: codes.map(hashToken), at: now() });
    pendingTotp = null;
    return { ok: true, codes };
  }

  /** ¿Es prudente publicar el panel en internet? null si lo es; si no, qué falta. */
  function remoteBlocker() {
    if (db.getAuthUser('owner')?.must_change) return 'Cambia primero la contraseña inicial.';
    if (!totp() && !(Number(db.getSetting('_passwordPolicy')) >= 2)) {
      return 'Antes de publicar el panel, cambia tu contraseña (mínimo 10 caracteres) o activa la verificación en dos pasos.';
    }
    return null;
  }

  function ensureInitialized() {
    applyLocalReset();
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
    db.setSetting('_passwordPolicy', 2);
    db.revokeAllSessions(username);
    if (bootstrapPasswordFile && fs.existsSync(bootstrapPasswordFile)) {
      try { fs.unlinkSync(bootstrapPasswordFile); } catch {}
    }
    db.recordAudit({ actor: username, action: 'password_updated', target: 'cc_auth', ip: actorIp });
    return { ok: true };
  }

  function login({ username = 'owner', password, code = '', ip = 'local', userAgent = '', remote = false, secure: secureRequest = false } = {}) {
    ensureInitialized();
    const own = loginLimiter.check(ip, false);
    const shared = remote ? remoteLimiter.check('all', false) : own;
    const limit = own.allowed ? shared : own;
    if (!limit.allowed) {
      return {
        ok: false,
        status: 429,
        retryAfterSec: limit.retryAfterSec,
        error: `Demasiados intentos fallidos. Espera ${limit.retryAfterSec} s.`,
      };
    }

    const user = db.getAuthUser(username);
    const passwordOk = Boolean(user) && verifyPasswordHash(password, user.password_salt, user.password_hash);
    const second = passwordOk ? checkSecondFactor(code) : { ok: false };
    if (passwordOk && second.missing) {
      return { ok: false, status: 401, needsCode: true, error: 'Escribe el código de tu aplicación de autenticación.' };
    }
    if (!passwordOk || !second.ok) {
      if (remote) remoteLimiter.recordFailure('all');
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
      return { ok: false, status: 401, needsCode: passwordOk, error: passwordOk ? 'El código no es válido o ya se usó.' : 'Credenciales inválidas.' };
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
    db.recordAudit({ actor: user.username, action: 'login_success', target: sessionId, details: { remote, recoveryCode: Boolean(second.usedRecovery) }, ip });
    const secure = secureCookies || secureRequest ? '; Secure' : '';
    return {
      ok: true,
      token: rawToken,
      csrfToken,
      mustChange: Boolean(user.must_change),
      session,
      cookie: `${COOKIE_NAME}=${encodeURIComponent(rawToken)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(sessionTtlMs / 1000)}${secure}`,
    };
  }

  /** Vuelve a pedir la contraseña con el mismo freno que el inicio de sesión. */
  function confirmPassword(session, password, ip) {
    const key = `confirm:${session.id}`;
    const limit = loginLimiter.check(key, false);
    if (!limit.allowed) return { ok: false, status: 429, error: `Demasiados intentos. Espera ${limit.retryAfterSec} s.` };
    const user = db.getAuthUser(session.username);
    if (user && verifyPasswordHash(password, user.password_salt, user.password_hash)) {
      loginLimiter.reset(key);
      return { ok: true };
    }
    loginLimiter.recordFailure(key);
    db.recordAudit({ actor: session.username, action: 'password_confirm_failed', target: 'cc_auth', ip });
    return { ok: false, status: 403, error: 'La contraseña no es correcta.' };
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
    // Un sello por minuto basta y evita escribir en la USB con cada petición.
    if (now() - Number(session.last_seen_at) > 60_000) db.touchSession(session.id);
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
    confirmPassword,
    verifyCsrf,
    logout,
    clientIp,
    beginTotp,
    confirmTotp,
    remoteBlocker,
    checkSecondFactor,
    totpEnabled: () => Boolean(totp()),
    recoveryCodesLeft: () => totp()?.recovery?.length || 0,
    disableTotp: () => db.setSetting('_totp', null),
    listSessions: currentId => db.listSessions(now()).map(item => ({
      id: item.id, ip: item.ip, device: item.user_agent, createdAt: item.created_at,
      lastSeenAt: item.last_seen_at, expiresAt: item.expires_at, current: item.id === currentId,
    })),
    clearCookieHeader: `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureCookies ? '; Secure' : ''}`,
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
