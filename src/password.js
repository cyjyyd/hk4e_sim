'use strict';

const crypto = require('crypto');

const SCRYPT_PREFIX = 'scrypt';
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, KEY_LEN, {
    N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM,
  });
  return [
    SCRYPT_PREFIX,
    SCRYPT_N, SCRYPT_R, SCRYPT_P,
    salt.toString('base64'),
    hash.toString('base64'),
  ].join('$');
}

function verifyPassword(password, stored) {
  if (!stored) return false;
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
  if (stored.startsWith(SCRYPT_PREFIX)) {
    const parts = stored.split('$');
    if (parts.length !== 6) return false;
    const n = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    const actual = crypto.scryptSync(password, salt, expected.length, {
      N: n, r, p, maxmem: SCRYPT_MAXMEM,
    });
    return crypto.timingSafeEqual(actual, expected);
  }
  // Legacy plaintext migration path (temporary; do not use in production).
  return stored === password;
}

module.exports = { hashPassword, verifyPassword };
