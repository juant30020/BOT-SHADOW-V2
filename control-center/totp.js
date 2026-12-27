'use strict';

// Segundo factor estándar (RFC 6238): compatible con Google Authenticator, Aegis, 1Password…
const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SEC = 30;

function newSecret(bytes = 20) {
  let bits = '';
  for (const byte of crypto.randomBytes(bytes)) bits += byte.toString(2).padStart(8, '0');
  return bits.match(/.{5}/g).map(chunk => ALPHABET[parseInt(chunk, 2)]).join('');
}

function decode(secret) {
  const bits = [...String(secret).toUpperCase().replace(/[^A-Z2-7]/g, '')]
    .map(char => ALPHABET.indexOf(char).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) || []).map(byte => parseInt(byte, 2)));
}

function codeAt(secret, counter) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hash = crypto.createHmac('sha1', decode(secret)).update(message).digest();
  const offset = hash.at(-1) & 0x0f;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Devuelve el paso usado (para impedir que el mismo código sirva dos veces) o null. */
function verifyCode(secret, code, { now = Date.now(), lastStep = 0 } = {}) {
  const clean = String(code || '').replace(/\D/g, '');
  if (clean.length !== 6) return null;
  const current = Math.floor(now / 1000 / STEP_SEC);
  for (const step of [current, current - 1, current + 1]) {
    if (step > lastStep && crypto.timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(clean))) return step;
  }
  return null;
}

const otpauthUrl = secret => `otpauth://totp/SHADOW:owner?secret=${secret}&issuer=SHADOW&algorithm=SHA1&digits=6&period=${STEP_SEC}`;

module.exports = { newSecret, codeAt, verifyCode, otpauthUrl };
