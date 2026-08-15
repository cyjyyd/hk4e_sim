'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { logger } = require('./logger');

function loadKeys(keysPath) {
  const read = (name) => fs.readFileSync(path.join(keysPath, name));
  const keys = {
    dispatchKey: read('dispatchKey.bin'),
    dispatchSeed: read('dispatchSeed.bin'),
    authPrivateKey: read('auth_private-key.der'),
    signingKey: read('SigningKey.der'),
    gameKeys: new Map(),
  };
  const gameDir = path.join(keysPath, 'game_keys');
  if (fs.existsSync(gameDir)) {
    for (const file of fs.readdirSync(gameDir)) {
      const m = /^(\d+)_Pub\.der$/.exec(file);
      if (m) keys.gameKeys.set(Number(m[1]), fs.readFileSync(path.join(gameDir, file)));
    }
  }
  return keys;
}

function xorBytes(data, key) {
  const out = Buffer.from(data);
  for (let i = 0; i < out.length; i++) {
    out[i] ^= key[i % key.length];
  }
  return out;
}

function decryptPassword(password, isCrypto, signingKeyDer) {
  if (!isCrypto) return password;
  if (typeof password !== 'string' || password.length === 0) return '';
  try {
    const key = crypto.createPrivateKey({
      key: signingKeyDer,
      format: 'der',
      type: 'pkcs8',
    });
    const decrypted = crypto.privateDecrypt(
      { key, padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(password, 'base64')
    );
    return decrypted.toString('utf8');
  } catch (e) {
    // Fall back to plaintext for compatibility (matches old server behavior).
    logger.warn('[crypto] RSA password decrypt failed, falling back to plaintext:', e.message);
    return password;
  }
}

function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

module.exports = { loadKeys, xorBytes, decryptPassword, randomHex };
