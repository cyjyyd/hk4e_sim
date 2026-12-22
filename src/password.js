'use strict';

const crypto = require('crypto');

const SCRYPT_PREFIX = 'scrypt';
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

function encodeHash(salt, hash) {
  return [
    SCRYPT_PREFIX,
    SCRYPT_N, SCRYPT_R, SCRYPT_P,
    salt.toString('base64'),
    hash.toString('base64'),
  ].join('$');
}

function hashPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new TypeError('password must be a non-empty string');
  }
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, KEY_LEN, {
    N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM,
  });
  return encodeHash(salt, hash);
}

function hashPasswordAsync(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return Promise.reject(new TypeError('password must be a non-empty string'));
  }
  const salt = crypto.randomBytes(16);
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, KEY_LEN, {
      N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM,
    }, (err, hash) => {
      if (err) reject(err);
      else resolve(encodeHash(salt, hash));
    });
  });
}

function verifyPassword(password, stored) {
  if (typeof password !== 'string' || password.length === 0) return false;
  if (!stored || typeof stored !== 'string') return false;
  if (stored.startsWith('$2')) {
    try {
      const bcrypt = require('bcryptjs');
      return bcrypt.compareSync(password, stored);
    } catch (e) {
      throw new Error(
        'bcrypt hash detected but bcryptjs is not installed; run `npm install bcryptjs` or reset the account password'
      );
    }
  }
  if (stored.startsWith(`${SCRYPT_PREFIX}$`)) {
    const parts = stored.split('$');
    if (parts.length !== 6) return false;
    const n = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    // Reject malformed parameters instead of letting a corrupted hash
    // trigger a huge allocation or a confusing crypto error.
    if (
      !Number.isInteger(n) || n < 2 || n > 1048576 || (n & (n - 1)) !== 0 ||
      !Number.isInteger(r) || r < 1 || r > 32 ||
      !Number.isInteger(p) || p < 1 || p > 32
    ) {
      return false;
    }
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    // Bounds-check storage-derived sizes before handing them to scryptSync:
    // a corrupted hash must never trigger an oversized allocation.
    if (salt.length === 0 || salt.length > 64 || expected.length === 0 || expected.length > 128) {
      return false;
    }
    let actual;
    try {
      actual = crypto.scryptSync(password, salt, expected.length, {
        N: n, r, p, maxmem: SCRYPT_MAXMEM,
      });
    } catch (e) {
      return false;
    }
    return crypto.timingSafeEqual(actual, expected);
  }
  return verifyLegacyPlaintext(password, stored);
}

function parseScryptHash(stored) {
  if (!stored || typeof stored !== 'string' || !stored.startsWith(`${SCRYPT_PREFIX}$`)) return null;
  const parts = stored.split('$');
  if (parts.length !== 6) return null;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (
    !Number.isInteger(n) || n < 2 || n > 1048576 || (n & (n - 1)) !== 0 ||
    !Number.isInteger(r) || r < 1 || r > 32 ||
    !Number.isInteger(p) || p < 1 || p > 32
  ) {
    return null;
  }
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  if (salt.length === 0 || salt.length > 64 || expected.length === 0 || expected.length > 128) {
    return null;
  }
  return { n, r, p, salt, expected };
}

function verifyLegacyPlaintext(password, stored) {
  const storedBytes = Buffer.from(stored, 'utf8');
  const passwordBytes = Buffer.from(password, 'utf8');
  if (storedBytes.length !== passwordBytes.length) return false;
  return crypto.timingSafeEqual(storedBytes, passwordBytes);
}

async function verifyPasswordAsync(password, stored) {
  if (typeof password !== 'string' || password.length === 0) return false;
  if (!stored || typeof stored !== 'string') return false;
  if (stored.startsWith('$2')) {
    try {
      const bcrypt = require('bcryptjs');
      return bcrypt.compare(password, stored);
    } catch (e) {
      throw new Error(
        'bcrypt hash detected but bcryptjs is not installed; run `npm install bcryptjs` or reset the account password'
      );
    }
  }
  const parsed = parseScryptHash(stored);
  if (stored.startsWith(`${SCRYPT_PREFIX}$`)) {
    if (!parsed) return false;
    const actual = await new Promise((resolve) => {
      crypto.scrypt(password, parsed.salt, parsed.expected.length, {
        N: parsed.n, r: parsed.r, p: parsed.p, maxmem: SCRYPT_MAXMEM,
      }, (err, hash) => resolve(err ? null : hash));
    });
    if (!actual || actual.length !== parsed.expected.length) return false;
    return crypto.timingSafeEqual(actual, parsed.expected);
  }
  return verifyLegacyPlaintext(password, stored);
}

module.exports = { hashPassword, hashPasswordAsync, verifyPassword, verifyPasswordAsync };
