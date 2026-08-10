'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { config } = require('../src/config');

const root = path.join(__dirname, '..');

test('config exposes an access address and at least one dispatch region', () => {
  assert.ok(config.server && config.server.accessAddress);
  assert.ok(Array.isArray(config.dispatch.regions) && config.dispatch.regions.length > 0);
  for (const region of config.dispatch.regions) {
    assert.ok(region.Name, 'region.Name');
    assert.ok(region.DispatchUrl, 'region.DispatchUrl');
  }
});

test('example config contains no deployment secrets or private domains', () => {
  const example = JSON.parse(fs.readFileSync(path.join(root, 'config.example.json'), 'utf8'));
  const text = JSON.stringify(example);
  assert.doesNotMatch(text, /wedaostudio|wdsky\.top|\/root\/genshin|0x4AAAA|BEGIN [A-Z ]*PRIVATE KEY/);
  assert.equal(example.admin.apiToken, '');
  assert.equal(example.muip.signSecret, '');
  assert.equal(example.turnstile.siteKey, '');
  assert.equal(example.turnstile.secretKey, '');
  assert.equal(example.mysql.user, 'hk4e_sim');
  assert.equal(example.mysql.database, 'hk4e_sim');
  assert.doesNotMatch(example.mysql.password, /jsy76nBmEpmWFXjd/);
});

test('public source does not reference private deployment paths or domains', () => {
  const files = [
    'src/admin.js',
    'src/email.js',
    'src/routes.js',
    'src/turnstile.js',
    'gm/gm-core.js',
    'gm/index.html',
    'tools/backup_uid_migration.py',
    'deploy/genshin-sdk-backup.service',
    'README.md',
  ];
  for (const rel of files) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.doesNotMatch(text, /wedaostudio\.dpdns\.org|wdsky\.top|\/root\/genshin\/srv/, rel);
  }
});
