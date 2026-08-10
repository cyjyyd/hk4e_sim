'use strict';

const fs = require('fs');
const path = require('path');

const REQUIRED_KEYS = [
  'SigningKey.der',
  'dispatchKey.bin',
  'dispatchSeed.bin',
  'auth_private-key.der',
];

const keysAvailable = REQUIRED_KEYS.every((name) =>
  fs.existsSync(path.join(__dirname, '..', 'keys', name))
);

module.exports = { keysAvailable, REQUIRED_KEYS };
