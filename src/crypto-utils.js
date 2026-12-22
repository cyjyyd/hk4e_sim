'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { logger } = require('./logger');

function loadKeys(keysPath) {
  const read = (name) => fs.readFileSync(path.join(keysPath, name));
  const signingKey = read('SigningKey.der');
  const keys = {
    dispatchKey: read('dispatchKey.bin'),
    dispatchSeed: read('dispatchSeed.bin'),
    authPrivateKey: read('auth_private-key.der'),
    signingKey,
    signingPrivateKey: crypto.createPrivateKey({
      key: signingKey,
      format: 'der',
      type: 'pkcs8',
    }),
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

function decryptPassword(password, isCrypto, signingKeyDer, signingPrivateKey) {
  if (!isCrypto) return password;
  if (typeof password !== 'string' || password.length === 0) return '';
  try {
    const key =
      signingPrivateKey ||
      crypto.createPrivateKey({
        key: signingKeyDer,
        format: 'der',
        type: 'pkcs8',
      });
    const cipher = Buffer.from(password, 'base64');
    const modulusBits =
      (key.asymmetricKeyDetails && key.asymmetricKeyDetails.modulusLength) || 2048;
    if (cipher.length !== modulusBits / 8) {
      logger.warn('[crypto] RSA password decrypt failed');
      return '';
    }
    const decrypted = crypto.privateDecrypt(
      { key, padding: crypto.constants.RSA_PKCS1_PADDING },
      cipher
    );
    return decrypted.toString('utf8');
  } catch (e) {
    // Fail closed: treating ciphertext as a password would skip RSA and
    // could leak decrypt diagnostics that help an attacker probe the key.
    logger.warn('[crypto] RSA password decrypt failed');
    return '';
  }
}

function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

module.exports = { loadKeys, xorBytes, decryptPassword, randomHex };
