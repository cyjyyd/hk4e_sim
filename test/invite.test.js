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
const { hashToken } = require('../src/token-utils');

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
  return { status: res.statusCode, headers: res.headers, body };
}

async function getRegToken(handler) {
  const page = await callHandler(handler, { method: 'GET', path: '/register' });
  const m = /name="token" value="([a-f0-9]+)"/.exec(page.body);
  assert.ok(m, 'registration token not found in page');
  return m[1];
}

class FakeGameDb {
  constructor() {
    this.taken = new Set();
  }
  async isUidTaken(uid) { return this.taken.has(uid); }
  async reservePlayerUid(uid) { this.taken.add(uid); }
  async deleteReservation(uid) { this.taken.delete(uid); }
  async syncBan() {}
  async syncUnban() {}
}

async function setup() {
  fs.rmSync('/tmp/sdk-proto-test-invite-accounts.json', { force: true });
  fs.rmSync('/tmp/sdk-proto-test-invite-accounts-settings.json', { force: true });
  const store = await createStore({ store: { type: 'file', path: '/tmp/sdk-proto-test-invite-accounts.json' } });
  await store.init();
  const keys = loadKeys(require('../src/config').resolve('./keys'));
  const state = { onlineCount: 0 };
  const testConfig = {
    ...config,
    redis: { ...(config.redis || {}), enabled: false },
    turnstile: { ...(config.turnstile || {}), enabled: false },
    admin: { apiToken: 'test-admin-token', sessionTtlMs: 86400000, pairTtlMs: 900000 },
    web: {
      ...(config.web || {}),
      registration: {
        ...(config.web.registration || {}),
        mode: 'invite',
        requireEmail: true,
        requireInviteCode: true,
      },
    },
  };
  const handler = createRouter({ config: testConfig, store, keys, state, gameDb: new FakeGameDb(), redis: null });
  return { handler, store };
}

async function createInvite(store, code, maxUses = 1) {
  await store.createInviteCode({
    codeHash: hashToken(code),
    maxUses,
    expiresAt: Date.now() + 3600000,
    createdBy: 'test',
  });
}

async function requestRegisterCode(handler, email, inviteCode) {
  const logs = [];
  const orig = console.log;
  console.log = (...args) => { logs.push(args.join(' ')); };
  try {
    const res = await callHandler(handler, {
      method: 'POST',
      path: '/authentication/email-code',
      body: { email, purpose: 'register', inviteCode },
    });
    return { res, logs };
  } finally {
    console.log = orig;
  }
}

function codeFromLogs(logs, email) {
  const line = logs.find((l) => l.includes(email));
  assert.ok(line, 'expected email code log for ' + email + ', logs=' + JSON.stringify(logs));
  const m = /验证码是：(\d{6})/.exec(line);
  assert.ok(m, 'code not found in log: ' + line);
  return m[1];
}

test('invite mode: email-code requires valid invite and register consumes it once', async () => {
  const { handler, store } = await setup();
  await createInvite(store, 'INVITE123');

  const bad = await requestRegisterCode(handler, 'a@example.com', 'WRONGCODE');
  assert.equal(bad.res.body.retcode, 0);
  assert.equal(bad.res.body.message, '若信息有效，验证码已发送');
  assert.equal(await store.getEmailVerification('a@example.com'), null);

  const ok = await requestRegisterCode(handler, 'b@example.com', 'INVITE123');
  assert.equal(ok.res.body.retcode, 0);
  const code = codeFromLogs(ok.logs, 'b@example.com');
  assert.ok(await store.getEmailVerification('b@example.com'));

  const token = await getRegToken(handler);
  const reg = await callHandler(handler, {
    method: 'POST',
    path: '/authentication/register',
    body: {
      username: 'inviteuser',
      password: 'password123',
      token,
      email: 'b@example.com',
      inviteCode: 'INVITE123',
      emailCode: code,
      website: '',
    },
  });
  assert.equal(reg.body.retcode, 0, JSON.stringify(reg.body));
  const account = await store.getAccountByName('inviteuser');
  assert.equal(account.email, 'b@example.com');
  assert.equal(await store.getEmailVerification('b@example.com'), null);
  const invite = await store.getInviteByCodeHash(hashToken('INVITE123'));
  assert.equal(invite.status, 'used');
  assert.equal(invite.usedCount, 1);

  // Reuse of a used invite is rejected.
  const again = await requestRegisterCode(handler, 'c@example.com', 'INVITE123');
  assert.equal(again.res.body.retcode, 0);
  assert.equal(await store.getEmailVerification('c@example.com'), null);
});

test('invite mode: register rejects missing/wrong invite and wrong email code', async () => {
  const { handler, store } = await setup();
  await createInvite(store, 'INVITE456');

  const noInvite = await callHandler(handler, {
    method: 'POST',
    path: '/authentication/register',
    body: { username: 'userx1', password: 'password123', token: await getRegToken(handler), email: 'x@example.com' },
  });
  assert.equal(noInvite.body.retcode, 1);

  const wrongCode = await requestRegisterCode(handler, 'y@example.com', 'INVITE456');
  const wrongReg = await callHandler(handler, {
    method: 'POST',
    path: '/authentication/register',
    body: {
      username: 'userx2',
      password: 'password123',
      token: await getRegToken(handler),
      email: 'y@example.com',
      inviteCode: 'INVITE456',
      emailCode: '000000',
      website: '',
    },
  });
  assert.equal(wrongReg.body.retcode, 1);
  assert.equal(wrongReg.body.message, '邮箱验证码错误或已过期');
  assert.ok(await store.getEmailVerification('y@example.com')); // still present for retry
  assert.equal(codeFromLogs(wrongCode.logs, 'y@example.com').length, 6);
});

test('bind email requires verification code', async () => {
  const { handler, store } = await setup();
  await createInvite(store, 'INVITE789');

  const { res: codeRes, logs } = await requestRegisterCode(handler, 'bind@example.com', 'INVITE789');
  assert.equal(codeRes.body.retcode, 0);
  const regCode = codeFromLogs(logs, 'bind@example.com');
  const token = await getRegToken(handler);
  const reg = await callHandler(handler, {
    method: 'POST',
    path: '/authentication/register',
    body: {
      username: 'binduser',
      password: 'password123',
      token,
      email: 'bind@example.com',
      inviteCode: 'INVITE789',
      emailCode: regCode,
      website: '',
    },
  });
  assert.equal(reg.body.retcode, 0);

  const login = await callHandler(handler, {
    method: 'POST',
    path: '/account/auth/login',
    body: { username: 'binduser', password: 'password123' },
  });
  assert.equal(login.body.retcode, 0);
  const auth = { authorization: 'Bearer ' + login.body.data.token };

  const logs2 = [];
  const orig = console.log;
  console.log = (...args) => { logs2.push(args.join(' ')); };
  let codeRes2;
  try {
    codeRes2 = await callHandler(handler, {
      method: 'POST',
      path: '/authentication/email-code',
      headers: auth,
      body: { email: 'new@example.com', purpose: 'bind_email' },
    });
  } finally {
    console.log = orig;
  }
  assert.equal(codeRes2.body.retcode, 0);
  const bindCode = codeFromLogs(logs2, 'new@example.com');

  const wrong = await callHandler(handler, {
    method: 'POST',
    path: '/account/bind-email',
    headers: auth,
    body: { email: 'new@example.com', password: 'password123', emailCode: '999999' },
  });
  assert.equal(wrong.status, 400);

  const right = await callHandler(handler, {
    method: 'POST',
    path: '/account/bind-email',
    headers: auth,
    body: { email: 'new@example.com', password: 'password123', emailCode: bindCode },
  });
  assert.equal(right.body.retcode, 0, JSON.stringify(right.body));
  const account = await store.getAccountByName('binduser');
  assert.equal(account.email, 'new@example.com');
  assert.equal(await store.getEmailVerification('new@example.com'), null);
});

test('admin API can generate, list and revoke invites', async () => {
  const { handler, store } = await setup();
  const h = { 'x-admin-token': 'test-admin-token' };
  const gen = await callHandler(handler, {
    method: 'POST',
    path: '/admins/invites',
    headers: h,
    body: { count: 2, ttlDays: 30, maxUses: 1, note: 'test' },
  });
  assert.equal(gen.body.retcode, 0, JSON.stringify(gen.body));
  assert.equal(gen.body.data.codes.length, 2);
  const code = gen.body.data.codes[0];

  const list = await callHandler(handler, { method: 'GET', path: '/admins/invites', headers: h });
  assert.equal(list.body.retcode, 0);
  assert.ok(list.body.data.invites.length >= 2);

  const revoke = await callHandler(handler, {
    method: 'POST',
    path: '/admins/invites/revoke',
    headers: h,
    body: { code },
  });
  assert.equal(revoke.body.retcode, 0);
  const invite = await store.getInviteByCodeHash(hashToken(code));
  assert.equal(invite.status, 'disabled');
});
