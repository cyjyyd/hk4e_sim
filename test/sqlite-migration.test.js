'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SQLiteStore } = require('../src/store-sqlite');

test('SQLite store auto-migrates legacy accounts.json on first init', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-sqlite-migration-'));
  const jsonPath = path.join(dir, 'accounts.json');
  const dbPath = path.join(dir, 'accounts.db');
  fs.writeFileSync(
    jsonPath,
    JSON.stringify({
      123456: {
        id: '123456',
        username: 'legacyuser',
        passwordHash: 'scrypt$legacy',
        email: 'legacy@example.test',
        token: null,
        sessionKey: null,
        permissions: ['user'],
        reservedPlayerId: 0,
        createdAt: '2026-08-10T00:00:00.000Z',
      },
    })
  );

  const store = new SQLiteStore(dbPath);
  try {
    await store.init();
    const account = await store.getAccountByName('legacyuser');
    assert.ok(account);
    assert.equal(account.id, '123456');
    assert.equal(account.email, 'legacy@example.test');
    assert.deepEqual(account.permissions, ['user']);
    assert.equal(fs.existsSync(jsonPath), true);
    assert.equal(fs.existsSync(dbPath), true);
  } finally {
    await store.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
