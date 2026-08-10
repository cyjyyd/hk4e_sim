'use strict';

const crypto = require('crypto');

const PREFIX = 'sha256$';

function hashToken(token) {
  return PREFIX + crypto.createHash('sha256').update(String(token)).digest('hex');
}

function isHashed(stored) {
  return typeof stored === 'string' && stored.startsWith(PREFIX);
}

function verifyToken(token, stored) {
  if (!token || !stored) return false;
  if (isHashed(stored)) return hashToken(token) === stored;
  return stored === token; // legacy plaintext compatibility
}

module.exports = { hashToken, isHashed, verifyToken, PREFIX };
