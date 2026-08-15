'use strict';

const crypto = require('crypto');

const PREFIX = 'sha256$';

function hashToken(token) {
  return PREFIX + crypto.createHash('sha256').update(String(token)).digest('hex');
}

function isHashed(stored) {
  return typeof stored === 'string' && stored.startsWith(PREFIX);
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function verifyToken(token, stored) {
  if (!token || !stored) return false;
  if (isHashed(stored)) return safeEqual(hashToken(String(token)), stored);
  return safeEqual(String(token), stored); // legacy plaintext compatibility
}

module.exports = { hashToken, isHashed, safeEqual, verifyToken, PREFIX };
