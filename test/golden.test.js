'use strict';

const baseTest = require('node:test');
const { keysAvailable } = require('../test-support/keys-available');
const test = keysAvailable ? baseTest : baseTest.skip;
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { config, resolve } = require('../src/config');
const { loadKeys, xorBytes } = require('../src/crypto-utils');
const { buildQueryRegionList } = require('../src/proto');
const { CUSTOM_CONFIG } = require('../src/responses');

test('query_region_list matches captured golden response byte-for-byte', () => {
  const keys = loadKeys(resolve(config.keysPath));
  const regions = config.dispatch.regions.map((r) => ({
    name: r.Name,
    title: r.Title,
    type: r.type || 'DEV_PUBLIC',
    dispatchUrl: r.DispatchUrl,
  }));
  const encrypted = xorBytes(Buffer.from(CUSTOM_CONFIG, 'utf8'), keys.dispatchKey);
  const generated = buildQueryRegionList(regions, {
    clientSecretKey: keys.dispatchSeed,
    clientCustomConfigEncrypted: encrypted,
  }).toString('base64');
  const golden = fs.readFileSync(
    path.join(__dirname, 'fixtures', 'query_region_list_golden.b64'),
    'utf8'
  ).trim();
  assert.equal(generated, golden);
});
