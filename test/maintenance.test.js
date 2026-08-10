'use strict';

const baseTest = require('node:test');
const { keysAvailable } = require('../test-support/keys-available');
const test = keysAvailable ? baseTest : baseTest.skip;
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const { config } = require('../src/config');
const { createStore } = require('../src/store');
const { loadKeys } = require('../src/crypto-utils');
const { createRouter } = require('../src/routes');

function makeReq({ method, path, body, headers }) {
  const req = new EventEmitter();
  req.method = method;
  req.url = path;
  req.socket = { remoteAddress: '127.0.0.1' };
  req.headers = headers || {};
  process.nextTick(() => {
    if (body !== undefined) {
      req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
    }
    req.emit('end');
  });
  return req;
}

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.statusCode = status;
      Object.assign(this.headers, headers || {});
    },
    end(chunk) {
      this.body += chunk || '';
    },
  };
  return res;
}

async function callHandler(handler, opts) {
  const res = makeRes();
  await handler(makeReq(opts), res);
  let body;
  try {
    body = JSON.parse(res.body);
  } catch (e) {
    body = res.body;
  }
  return { status: res.statusCode, body };
}

class FakeGameDb {
  async isUidTaken() { return false; }
  async reservePlayerUid() {}
  async deleteReservation() {}
  async syncBan() {}
  async syncUnban() {}
}

async function setup() {
  fs.rmSync('/tmp/sdk-proto-test-maintenance-accounts.json', { force: true });
  fs.rmSync('/tmp/sdk-proto-test-maintenance-accounts-settings.json', { force: true });
  const store = await createStore({ store: { type: 'file', path: '/tmp/sdk-proto-test-maintenance-accounts.json' } });
  await store.init();
  const keys = loadKeys(require('../src/config').resolve('./keys'));
  const state = { onlineCount: 0 };
  const testConfig = {
    ...config,
    redis: { ...(config.redis || {}), enabled: false },
    turnstile: { ...(config.turnstile || {}), enabled: false },
    admin: { apiToken: 'test-admin-token', sessionTtlMs: 86400000, pairTtlMs: 900000 },
    maintenance: { enabled: false, message: '测试维护中', blockGameLogin: true, blockRegister: true, blockAccountCenter: false },
    cloudflareAccess: { enabled: false, allowInternal: true },
  };
  const handler = createRouter({ config: testConfig, store, keys, state, gameDb: new FakeGameDb(), redis: null });
  return { handler, store };
}

test('maintenance mode blocks login/register and can be toggled via admin API', async () => {
  const { handler, store } = await setup();
  const adminHeaders = { 'x-admin-token': 'test-admin-token' };

  const loginBefore = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'nobody', password: 'whatever1', is_crypto: false },
  });
  assert.notEqual(loginBefore.body.message, '测试维护中'); // reaches normal auth path

  const enable = await callHandler(handler, {
    method: 'POST',
    path: '/admins/maintenance',
    headers: adminHeaders,
    body: { enabled: true, message: '测试维护中' },
  });
  assert.equal(enable.body.retcode, 0, JSON.stringify(enable.body));
  assert.equal(enable.body.data.maintenance.enabled, true);

  const login = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'nobody', password: 'whatever1', is_crypto: false },
  });
  assert.equal(login.body.retcode, 1);
  assert.equal(login.body.message, '测试维护中');

  const regPage = await callHandler(handler, { method: 'GET', path: '/register' });
  assert.match(regPage.body, /维护中/);

  const reg = await callHandler(handler, {
    method: 'POST',
    path: '/authentication/register',
    body: { username: 'maintuser', password: 'password123', token: 'whatever' },
  });
  assert.equal(reg.body.retcode, 1);

  const status = await callHandler(handler, { method: 'GET', path: '/status/server' });
  assert.equal(status.body.status.maintenance, true);

  // Account center remains available by default.
  const accountPage = await callHandler(handler, { method: 'GET', path: '/account/login' });
  assert.match(accountPage.body, /账号中心/);

  // Persisted in store.
  const saved = await store.getSetting('maintenance');
  assert.equal(saved.enabled, true);

  const enableCenter = await callHandler(handler, {
    method: 'POST',
    path: '/admins/maintenance',
    headers: adminHeaders,
    body: { blockAccountCenter: true },
  });
  assert.equal(enableCenter.body.retcode, 0);
  const blockedAccount = await callHandler(handler, { method: 'GET', path: '/account/login' });
  assert.match(blockedAccount.body, /维护中/);

  const disable = await callHandler(handler, {
    method: 'POST',
    path: '/admins/maintenance',
    headers: adminHeaders,
    body: { enabled: false },
  });
  assert.equal(disable.body.retcode, 0);
  const loginAfter = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'nobody', password: 'whatever1', is_crypto: false },
  });
  assert.notEqual(loginAfter.body.message, '测试维护中');
});

test('maintenance mode rejects admin API changes without admin auth', async () => {
  const { handler } = await setup();
  const denied = await callHandler(handler, {
    method: 'POST',
    path: '/admins/maintenance',
    body: { enabled: true },
  });
  assert.equal(denied.status, 401);
});
