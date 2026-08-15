'use strict';

const baseTest = require('node:test');
const { keysAvailable } = require('../test-support/keys-available');
const test = keysAvailable ? baseTest : baseTest.skip;
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const crypto = require('crypto');
const { config } = require('../src/config');
const { createStore } = require('../src/store');
const { loadKeys } = require('../src/crypto-utils');
const { createRouter } = require('../src/routes');
const { hashToken } = require('../src/token-utils');
const { hashPassword } = require('../src/password');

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

async function register(handler, username, password, opts = {}) {
  const token = opts.token !== undefined ? opts.token : await getRegToken(handler);
  return callHandler(handler, {
    method: 'POST',
    path: '/authentication/register',
    body: { username, password, token, website: opts.website || '' },
  });
}

class FakeGameDb {
  constructor() {
    this.taken = new Set();
    this.reservations = [];
    this.syncBanCalls = [];
    this.syncUnbanCalls = [];
  }

  async isUidTaken(uid) {
    return this.taken.has(uid);
  }

  async reservePlayerUid(uid) {
    this.reservations.push(uid);
    this.taken.add(uid);
    this.taken.add(String(uid));
  }

  async deleteReservation(uid) {
    this.taken.delete(uid);
    this.taken.delete(String(uid));
    this.taken.delete(Number(uid));
  }

  async syncBan(arg) {
    this.syncBanCalls.push(arg);
  }

  async syncUnban(uid) {
    this.syncUnbanCalls.push(uid);
  }
}

async function setup(cfg = config) {
  fs.rmSync('/tmp/sdk-proto-test-accounts.json', { force: true });
  fs.rmSync('/tmp/sdk-proto-test-accounts-settings.json', { force: true });
  const store = await createStore({ store: { type: 'file', path: '/tmp/sdk-proto-test-accounts.json' } });
  await store.init();
  const keys = loadKeys(require('../src/config').resolve('./keys'));
  const state = { onlineCount: 0 };
  const gameDb = new FakeGameDb();
  const testConfig = {
    ...cfg,
    redis: { ...(cfg.redis || {}), enabled: false },
    turnstile: { ...(cfg.turnstile || {}), enabled: false },
    web: {
      ...(cfg.web || {}),
      registration: {
        ...((cfg.web && cfg.web.registration) || {}),
        mode: 'open',
        requireEmail: false,
        requireInviteCode: false,
      },
    },
  };
  const handler = createRouter({ config: testConfig, store, keys, state, gameDb, redis: null });
  return { handler, gameDb, store };
}

test('login with correct password succeeds and combo exchange works', async () => {
  const { handler, store } = await setup();
  const reg = await register(handler, 'tester', 'password123');
  assert.equal(reg.body.retcode, 0, JSON.stringify(reg.body));
  const create = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'tester', password: 'password123', is_crypto: false },
  });
  assert.equal(create.body.retcode, 0, JSON.stringify(create.body));
  const token = create.body.data.account.token;
  assert.ok(token);
  assert.equal(create.body.data.device_grant_required, false);
  assert.equal(create.body.data.account.name, '');
  const storedAccount = await store.getAccountById(create.body.data.account.uid);
  assert.match(storedAccount.sessionKey, /^sha256\$/);

  const verify = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/verify',
    body: { uid: create.body.data.account.uid, token },
  });
  assert.equal(verify.body.retcode, 0);

  const combo = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/combo/granter/login/v2/login',
    body: {
      app_id: 4,
      channel_id: 1,
      data: JSON.stringify({ uid: create.body.data.account.uid, token, guest: false }),
    },
  });
  assert.equal(combo.body.retcode, 0, JSON.stringify(combo.body));
  assert.ok(combo.body.data.combo_token);
  assert.equal(combo.body.data.open_id, create.body.data.account.uid);
});

test('wrong password is rejected', async () => {
  const { handler } = await setup();
  const reg = await register(handler, 'baduser', 'password123');
  assert.equal(reg.body.retcode, 0);
  const first = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'baduser', password: 'password123', is_crypto: false },
  });
  assert.equal(first.body.retcode, 0);
  const wrong = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'baduser', password: 'wrongpass', is_crypto: false },
  });
  assert.equal(wrong.body.retcode, -201);
});

test('is_crypto RSA password login succeeds', async () => {
  const { handler } = await setup();
  const reg = await register(handler, 'rsauser', 'rsapassword123');
  assert.equal(reg.body.retcode, 0, JSON.stringify(reg.body));
  const privateKeyDer = fs.readFileSync(require('../src/config').resolve('./keys/SigningKey.der'));
  const privateKey = crypto.createPrivateKey({ key: privateKeyDer, format: 'der', type: 'pkcs8' });
  const publicKey = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
  const encrypted = crypto.publicEncrypt(
    { key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from('rsapassword123', 'utf8')
  ).toString('base64');
  const result = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'rsauser', password: encrypted, is_crypto: true },
  });
  assert.equal(result.body.retcode, 0, JSON.stringify(result.body));
});

test('registration rejects duplicate usernames and short passwords', async () => {
  const { handler } = await setup();
  const first = await register(handler, 'dupuser', 'password123');
  assert.equal(first.body.retcode, 0);
  const dup = await register(handler, 'dupuser', 'password456');
  assert.equal(dup.body.retcode, 1);
  const short = await register(handler, 'shortpw', 'short');
  assert.equal(short.body.retcode, 1);
});

test('username availability endpoint reports taken, free and invalid names', async () => {
  const { handler, store } = await setup();
  await store.createAccount({ id: 700000004, username: 'availuser', passwordHash: 'scrypt$x' });

  const taken = await callHandler(handler, {
    method: 'GET',
    path: '/authentication/check-username?username=availuser',
  });
  assert.deepEqual(taken.body.data, { valid: true, available: false });

  const free = await callHandler(handler, {
    method: 'GET',
    path: '/authentication/check-username?username=brandnewuser',
  });
  assert.deepEqual(free.body.data, { valid: true, available: true });

  const invalid = await callHandler(handler, {
    method: 'GET',
    path: '/authentication/check-username?username=ab',
  });
  assert.deepEqual(invalid.body.data, { valid: false, available: false });
});

test('registration allocates unique 9-digit UID and reserves t_player_uid', async () => {
  const { handler, gameDb } = await setup();
  const reg = await register(handler, 'uidtest', 'password123');
  assert.equal(reg.body.retcode, 0, JSON.stringify(reg.body));
  const uid = reg.body.data.uid;
  assert.match(String(uid), /^[1-9]\d{8}$/);
  assert.ok(gameDb.reservations.includes(Number(uid)));
});

test('default route serves HTML page and /register issues a token', async () => {
  const { handler } = await setup();
  const root = await callHandler(handler, { method: 'GET', path: '/' });
  assert.equal(root.status, 200);
  assert.match(root.body, /WDGenKit/);
  assert.match(root.body, /平行世界线 · 还原神作/);
  assert.match(root.body, /\/account\/login/);
  assert.doesNotMatch(root.body, /\/admins\/login/);
  assert.doesNotMatch(root.body, /这是一个空白页面/);
  assert.match(root.body, /\/assets\/bg-1\.jpg/);
  const page = await callHandler(handler, { method: 'GET', path: '/register' });
  assert.equal(page.status, 200);
  assert.match(page.body, /name="token" value="[a-f0-9]+"/);
});

test('assets route serves background images and blocks traversal', async () => {
  const { handler } = await setup();
  const img = await callHandler(handler, { method: 'GET', path: '/assets/bg-1.jpg' });
  assert.equal(img.status, 200);
  assert.equal(img.headers['Content-Type'], 'image/jpeg');
  assert.ok(img.body.length > 0);
  const favicon = await callHandler(handler, { method: 'GET', path: '/assets/favicon.svg' });
  assert.equal(favicon.status, 200);
  assert.equal(favicon.headers['Content-Type'], 'image/svg+xml');
  assert.ok(favicon.body.length > 0);
  const missing = await callHandler(handler, { method: 'GET', path: '/assets/nope.jpg' });
  assert.equal(missing.status, 404);
  const traversal = await callHandler(handler, { method: 'GET', path: '/assets/%2e%2e/config.json' });
  assert.equal(traversal.status, 404);
});

test('registration without token or with honeypot is rejected', async () => {
  const { handler } = await setup();
  const noToken = await register(handler, 'notoken', 'password123', { token: '' });
  assert.equal(noToken.body.retcode, 1);
  const honeypot = await register(handler, 'honeypot', 'password123', { website: 'http://spam' });
  assert.equal(honeypot.body.retcode, 1);
});

test('registration is rate limited per IP', async () => {
  const limitedConfig = {
    ...config,
    web: {
      ...config.web,
      registration: {
        ...config.web.registration,
        limits: {
          perIp: { count: 2, windowSeconds: 600 },
          global: { count: 100, windowSeconds: 3600 },
        },
      },
    },
  };
  const { handler } = await setup(limitedConfig);
  const first = await register(handler, 'rate1', 'password123');
  assert.equal(first.body.retcode, 0, JSON.stringify(first.body));
  const second = await register(handler, 'rate2', 'password123');
  assert.equal(second.body.retcode, 0);
  const third = await register(handler, 'rate3', 'password123');
  assert.equal(third.body.retcode, 1);
  assert.match(third.body.message, /频繁/);
});

test('admin API requires token and lists accounts', async () => {
  const adminConfig = {
    ...config,
    admin: { ...(config.admin || {}), apiToken: 'test-admin-token' },
  };
  const { handler, gameDb } = await setup(adminConfig);
  const noAuth = await callHandler(handler, { method: 'GET', path: '/admins/accounts' });
  assert.equal(noAuth.status, 401);
  const ok = await callHandler(handler, {
    method: 'GET',
    path: '/admins/accounts',
    headers: { 'x-admin-token': 'test-admin-token' },
  });
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray(ok.body.data.accounts));
});

test('account lockout uses exponential backoff and blocks login', async () => {
  const lockConfig = {
    ...config,
    lockout: { threshold: 2, baseMs: 60000, factor: 2, maxMs: 3600000 },
  };
  const { handler, store } = await setup(lockConfig);
  const reg = await register(handler, 'lockuser', 'password123');
  assert.equal(reg.body.retcode, 0);

  const wrong1 = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'lockuser', password: 'wrongpass', is_crypto: false },
  });
  assert.equal(wrong1.body.retcode, -201);

  const wrong2 = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'lockuser', password: 'wrongpass', is_crypto: false },
  });
  assert.equal(wrong2.body.retcode, -201);
  assert.match(wrong2.body.message, /锁定/);

  const locked = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'lockuser', password: 'password123', is_crypto: false },
  });
  assert.match(locked.body.message, /锁定/);

  const account = await store.getAccountByName('lockuser');
  account.lockUntil = 0;
  account.lockLevel = 0;
  account.failedLoginCount = 0;
  await store.updateAccount(account);

  const ok = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'lockuser', password: 'password123', is_crypto: false },
  });
  assert.equal(ok.body.retcode, 0);
});

test('admin can ban and unban an account', async () => {
  const adminConfig = {
    ...config,
    admin: { ...(config.admin || {}), apiToken: 'test-admin-token' },
  };
  const { handler, gameDb } = await setup(adminConfig);
  const reg = await register(handler, 'banuser', 'password123');
  assert.equal(reg.body.retcode, 0);
  const uid = reg.body.data.uid;
  const headers = { 'x-admin-token': 'test-admin-token' };

  const ban = await callHandler(handler, {
    method: 'POST',
    path: `/admins/accounts/${uid}/ban`,
    headers,
    body: { reason: 'cheat test', durationMs: 60000 },
  });
  assert.equal(ban.body.retcode, 0);
  assert.equal(gameDb.syncBanCalls.length, 1);

  const get = await callHandler(handler, { method: 'GET', path: `/admins/accounts/${uid}`, headers });
  assert.equal(get.body.data.account.banned, true);
  assert.equal(get.body.data.account.banReason, 'cheat test');

  const unban = await callHandler(handler, {
    method: 'POST',
    path: `/admins/accounts/${uid}/unban`,
    headers,
    body: {},
  });
  assert.equal(unban.body.retcode, 0);
  assert.equal(gameDb.syncUnbanCalls.length, 1);
  const get2 = await callHandler(handler, { method: 'GET', path: `/admins/accounts/${uid}`, headers });
  assert.equal(get2.body.data.account.banned, false);
});

test('admin pairing approval and session login flow', async () => {
  const { handler, store } = await setup();
  const pair = await callHandler(handler, {
    method: 'POST',
    path: '/admins/auth/pair',
    body: { username: 'newadmin', password: 'password123' },
  });
  assert.equal(pair.body.retcode, 0, JSON.stringify(pair.body));
  const code = pair.body.data.code;
  assert.ok(code);

  const pending = await store.getAdminPendingByCode(code);
  assert.ok(pending);
  await store.createAdmin({
    username: pending.username,
    passwordHash: pending.passwordHash,
    role: 'admin',
  });
  await store.removeAdminPending(pending.username);

  const login = await callHandler(handler, {
    method: 'POST',
    path: '/admins/auth/login',
    body: { username: 'newadmin', password: 'password123' },
  });
  assert.equal(login.body.retcode, 0, JSON.stringify(login.body));
  const token = login.body.data.token;
  assert.ok(token);

  const me = await callHandler(handler, {
    method: 'GET',
    path: '/admins/me',
    headers: { authorization: 'Bearer ' + token },
  });
  assert.equal(me.body.retcode, 0);
  assert.equal(me.body.data.username, 'newadmin');
  assert.equal(me.body.data.role, 'admin');

  const accounts = await callHandler(handler, {
    method: 'GET',
    path: '/admins/accounts',
    headers: { authorization: 'Bearer ' + token },
  });
  assert.equal(accounts.body.retcode, 0);
  assert.ok(Array.isArray(accounts.body.data.accounts));
});

test('device binding enforces bound device', async () => {
  const { handler, store } = await setup();
  const reg = await register(handler, 'devuser', 'password123');
  assert.equal(reg.body.retcode, 0);

  const login1 = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    headers: { 'x-rpc-device_id': 'device-a', 'x-rpc-device_fp': 'fp-a' },
    body: { account: 'devuser', password: 'password123', is_crypto: false },
  });
  assert.equal(login1.body.retcode, 0, JSON.stringify(login1.body));
  const account = await store.getAccountByName('devuser');
  assert.equal(account.boundDevices.length, 1);

  const login2 = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    headers: { 'x-rpc-device_id': 'device-b', 'x-rpc-device_fp': 'fp-b' },
    body: { account: 'devuser', password: 'password123', is_crypto: false },
  });
  assert.equal(login2.body.retcode, -201);
  assert.match(login2.body.message, /设备/);

  const login3 = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    headers: { 'x-rpc-device_id': 'device-a', 'x-rpc-device_fp': 'fp-a' },
    body: { account: 'devuser', password: 'password123', is_crypto: false },
  });
  assert.equal(login3.body.retcode, 0);
});

test('combo login binds device from headers', async () => {
  const { handler, store } = await setup();
  await register(handler, 'combodev', 'password123');

  const login = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'combodev', password: 'password123', is_crypto: false },
  });
  assert.equal(login.body.retcode, 0);
  const token = login.body.data.account.token;
  const uid = login.body.data.account.uid;

  const combo = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/combo/granter/login/v2/login',
    headers: { 'x-rpc-device_id': 'combo-device-1', 'x-rpc-device_fp': 'combo-fp-1' },
    body: {
      app_id: 4,
      channel_id: 1,
      data: JSON.stringify({ uid, token, guest: false }),
      device: 'PC',
    },
  });
  assert.equal(combo.body.retcode, 0, JSON.stringify(combo.body));
  const account = await store.getAccountByName('combodev');
  assert.ok(account.boundDevices.find((d) => d.id === 'combo-device-1'));
  assert.equal(account.boundDevices.find((d) => d.id === 'combo-device-1').fp, 'combo-fp-1');
});

test('session expires and logout invalidates session', async () => {
  const { handler, store } = await setup();
  const reg = await register(handler, 'sessionuser', 'password123');
  assert.equal(reg.body.retcode, 0);

  const login = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'sessionuser', password: 'password123', is_crypto: false },
  });
  assert.equal(login.body.retcode, 0);
  const token = login.body.data.account.token;

  const account = await store.getAccountByName('sessionuser');
  account.sessionKeyExpiresAt = Date.now() - 1000;
  await store.updateAccount(account);

  const expired = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/verify',
    body: { uid: account.id, token },
  });
  assert.equal(expired.body.retcode, -201);
  assert.match(expired.body.message, /过期/);

  const login2 = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'sessionuser', password: 'password123', is_crypto: false },
  });
  assert.equal(login2.body.retcode, 0);
  const token2 = login2.body.data.account.token;

  const logout = await callHandler(handler, {
    method: 'POST',
    path: '/authentication/logout',
    body: { uid: account.id, token: token2 },
  });
  assert.equal(logout.body.retcode, 0);

  const after = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/verify',
    body: { uid: account.id, token: token2 },
  });
  assert.equal(after.body.retcode, -201);
});

test('registration binds email and rejects duplicate email', async () => {
  const { handler } = await setup();
  const reg = await callHandler(handler, {
    method: 'POST',
    path: '/authentication/register',
    body: {
      username: 'emailuser',
      password: 'password123',
      token: await getRegToken(handler),
      email: 'user@example.com',
    },
  });
  assert.equal(reg.body.retcode, 0, JSON.stringify(reg.body));
  const dup = await callHandler(handler, {
    method: 'POST',
    path: '/authentication/register',
    body: {
      username: 'emailuser2',
      password: 'password123',
      token: await getRegToken(handler),
      email: 'user@example.com',
    },
  });
  assert.equal(dup.body.retcode, 1);
});

test('account center login, change password, bind email', async () => {
  const { handler, store } = await setup();
  await register(handler, 'centeruser', 'password123');

  const login = await callHandler(handler, {
    method: 'POST',
    path: '/account/auth/login',
    body: { username: 'centeruser', password: 'password123' },
  });
  assert.equal(login.body.retcode, 0, JSON.stringify(login.body));
  const webToken = login.body.data.token;
  const auth = { authorization: 'Bearer ' + webToken };

  const me = await callHandler(handler, { method: 'GET', path: '/account/me', headers: auth });
  assert.equal(me.body.data.account.username, 'centeruser');

  const logs = [];
  const orig = console.log;
  console.log = (...args) => { logs.push(args.join(' ')); };
  let codeRes;
  try {
    codeRes = await callHandler(handler, {
      method: 'POST',
      path: '/authentication/email-code',
      headers: auth,
      body: { email: 'center@example.com', purpose: 'bind_email' },
    });
  } finally {
    console.log = orig;
  }
  assert.equal(codeRes.body.retcode, 0, JSON.stringify(codeRes.body));
  const codeLine = logs.find((l) => l.includes('center@example.com'));
  const m = /验证码是：(\d{6})/.exec(codeLine || '');
  assert.ok(m, 'bind code not found: ' + JSON.stringify(logs));

  const bind = await callHandler(handler, {
    method: 'POST',
    path: '/account/bind-email',
    headers: auth,
    body: { email: 'center@example.com', password: 'password123', emailCode: m[1] },
  });
  assert.equal(bind.body.retcode, 0, JSON.stringify(bind.body));

  const noCodeChange = await callHandler(handler, {
    method: 'POST',
    path: '/account/change-password',
    headers: auth,
    body: { oldPassword: 'password123', newPassword: 'newpassword123' },
  });
  assert.equal(noCodeChange.status, 400);
  assert.match(noCodeChange.body.message, /验证码/);

  const logs2 = [];
  const orig2 = console.log;
  console.log = (...args) => { logs2.push(args.join(' ')); };
  let changeCodeRes;
  try {
    changeCodeRes = await callHandler(handler, {
      method: 'POST',
      path: '/authentication/email-code',
      headers: auth,
      body: { purpose: 'change_password' },
    });
  } finally {
    console.log = orig2;
  }
  assert.equal(changeCodeRes.body.retcode, 0, JSON.stringify(changeCodeRes.body));
  const changeLine = logs2.find((l) => l.includes('center@example.com'));
  const m2 = /验证码是：(\d{6})/.exec(changeLine || '');
  assert.ok(m2, 'change-password code not found: ' + JSON.stringify(logs2));

  const change = await callHandler(handler, {
    method: 'POST',
    path: '/account/change-password',
    headers: auth,
    body: { oldPassword: 'password123', newPassword: 'newpassword123', emailCode: m2[1] },
  });
  assert.equal(change.body.retcode, 0);

  const account = await store.getAccountByName('centeruser');
  assert.equal(account.email, 'center@example.com');
  assert.equal(account.sessionKey, null);
});

test('unbind device requires bound email and email verification code', async () => {
  const { handler, store } = await setup();
  await register(handler, 'devuser', 'password123');
  const account = await store.getAccountByName('devuser');
  account.email = 'dev@example.com';
  account.boundDevices = [{ id: 'dev-1', firstSeen: Date.now() }];
  await store.updateAccount(account);

  const login = await callHandler(handler, {
    method: 'POST',
    path: '/account/auth/login',
    body: { username: 'devuser', password: 'password123' },
  });
  assert.equal(login.body.retcode, 0);
  const auth = { authorization: 'Bearer ' + login.body.data.token };

  const noCode = await callHandler(handler, {
    method: 'POST',
    path: '/account/unbind-device',
    headers: auth,
    body: { deviceId: 'dev-1', password: 'password123' },
  });
  assert.equal(noCode.status, 400);
  assert.match(noCode.body.message, /验证码/);

  const logs = [];
  const orig = console.log;
  console.log = (...args) => { logs.push(args.join(' ')); };
  let codeRes;
  try {
    codeRes = await callHandler(handler, {
      method: 'POST',
      path: '/authentication/email-code',
      headers: auth,
      body: { purpose: 'unbind_device' },
    });
  } finally {
    console.log = orig;
  }
  assert.equal(codeRes.body.retcode, 0, JSON.stringify(codeRes.body));
  const line = logs.find((l) => l.includes('dev@example.com'));
  const m = /验证码是：(\d{6})/.exec(line || '');
  assert.ok(m, 'unbind code not found: ' + JSON.stringify(logs));

  const ok = await callHandler(handler, {
    method: 'POST',
    path: '/account/unbind-device',
    headers: auth,
    body: { deviceId: 'dev-1', password: 'password123', emailCode: m[1] },
  });
  assert.equal(ok.body.retcode, 0, JSON.stringify(ok.body));
  const after = await store.getAccountByName('devuser');
  assert.equal(after.boundDevices.length, 0);
  assert.equal(await store.getEmailVerification('dev@example.com'), null);
});

test('password reset flow with email token', async () => {
  const { handler, store } = await setup();
  await register(handler, 'resetuser', 'password123');
  const account = await store.getAccountByName('resetuser');
  account.email = 'reset@example.com';
  await store.updateAccount(account);

  const token = 'reset-token-1234567890abcdef';
  await store.createPasswordReset({
    tokenHash: hashToken(token),
    uid: account.id,
    expiresAt: Date.now() + 60 * 1000,
  });

  const reset = await callHandler(handler, {
    method: 'POST',
    path: '/authentication/reset-password',
    body: { token, password: 'newpass12345' },
  });
  assert.equal(reset.body.retcode, 0, JSON.stringify(reset.body));

  const login = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'resetuser', password: 'newpass12345', is_crypto: false },
  });
  assert.equal(login.body.retcode, 0);
});

test('one-time login code is generated in account center and usable once', async () => {
  const { handler, store } = await setup();
  await register(handler, 'codeuser', 'password123');

  const webLogin = await callHandler(handler, {
    method: 'POST',
    path: '/account/auth/login',
    body: { username: 'codeuser', password: 'password123' },
  });
  assert.equal(webLogin.body.retcode, 0);
  const auth = { authorization: 'Bearer ' + webLogin.body.data.token };

  const gen = await callHandler(handler, {
    method: 'POST',
    path: '/account/login-code',
    headers: auth,
    body: '{}',
  });
  assert.equal(gen.body.retcode, 0, JSON.stringify(gen.body));
  assert.equal(gen.body.data.code.length, 10);
  assert.ok(await store.getLoginCode('codeuser'));

  const game1 = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'codeuser', password: gen.body.data.code, is_crypto: false },
  });
  assert.equal(game1.body.retcode, 0, JSON.stringify(game1.body));
  assert.equal(await store.getLoginCode('codeuser'), null);

  const game2 = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'codeuser', password: gen.body.data.code, is_crypto: false },
  });
  assert.equal(game2.body.retcode, -201);
});

test('login code can be revoked from account center', async () => {
  const { handler, store } = await setup();
  await register(handler, 'revokecode', 'password123');
  const webLogin = await callHandler(handler, {
    method: 'POST',
    path: '/account/auth/login',
    body: { username: 'revokecode', password: 'password123' },
  });
  const auth = { authorization: 'Bearer ' + webLogin.body.data.token };
  const gen = await callHandler(handler, {
    method: 'POST',
    path: '/account/login-code',
    headers: auth,
    body: '{}',
  });
  assert.equal(gen.body.retcode, 0);

  const revoke = await callHandler(handler, {
    method: 'DELETE',
    path: '/account/login-code',
    headers: auth,
  });
  assert.equal(revoke.body.retcode, 0);
  assert.equal(await store.getLoginCode('revokecode'), null);

  const game = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'revokecode', password: gen.body.data.code, is_crypto: false },
  });
  assert.equal(game.body.retcode, -201);
});

test('admin GM page and API proxy require admin auth', async () => {
  const { handler, store } = await setup();
  await store.createAdmin({
    username: 'gmadmin',
    passwordHash: hashPassword('password123'),
    role: 'admin',
  });
  const login = await callHandler(handler, {
    method: 'POST',
    path: '/admins/auth/login',
    body: { username: 'gmadmin', password: 'password123' },
  });
  assert.equal(login.body.retcode, 0, JSON.stringify(login.body));
  const auth = { authorization: 'Bearer ' + login.body.data.token };

  const page = await callHandler(handler, { method: 'GET', path: '/admins/gm', headers: auth });
  assert.equal(page.status, 200);
  assert.match(page.body, /WDGenKit GM 工具/);

  const cfg = await callHandler(handler, { method: 'GET', path: '/admins/gm/api/config', headers: auth });
  assert.equal(cfg.body.retcode, 0, JSON.stringify(cfg.body));
  assert.ok(cfg.body.data.muip);

  const noAuth = await callHandler(handler, { method: 'GET', path: '/admins/gm/api/config' });
  assert.equal(noAuth.status, 401);
});

test('banned account is rejected by verify/combo and deleting it syncs game unban', async () => {
  const adminConfig = {
    ...config,
    admin: { ...(config.admin || {}), apiToken: 'test-admin-token' },
  };
  const { handler, store, gameDb } = await setup(adminConfig);
  const reg = await register(handler, 'verifybanuser', 'password123');
  assert.equal(reg.body.retcode, 0);
  const uid = reg.body.data.uid;

  const login = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'verifybanuser', password: 'password123', is_crypto: false },
  });
  assert.equal(login.body.retcode, 0);
  const token = login.body.data.account.token;

  const ban = await callHandler(handler, {
    method: 'POST',
    path: `/admins/accounts/${uid}/ban`,
    headers: { 'x-admin-token': 'test-admin-token' },
    body: { reason: 'verify ban test', durationMs: 60000 },
  });
  assert.equal(ban.body.retcode, 0);

  const verify = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/verify',
    body: { uid, token },
  });
  assert.equal(verify.body.retcode, -201);
  assert.match(verify.body.message, /封禁/);

  const combo = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/combo/granter/login/v2/login',
    body: {
      app_id: 4,
      channel_id: 1,
      data: JSON.stringify({ uid, token, guest: false }),
    },
  });
  assert.equal(combo.body.retcode, -201);
  assert.match(combo.body.message, /封禁/);

  const del = await callHandler(handler, {
    method: 'DELETE',
    path: `/admins/accounts/${uid}`,
    headers: { 'x-admin-token': 'test-admin-token' },
  });
  assert.equal(del.body.retcode, 0);
  assert.equal(await store.getAccountById(uid), null);
  assert.equal(gameDb.syncUnbanCalls.length, 1);
  assert.equal(gameDb.taken.has(Number(uid)), false);
});

test('verify and combo accept numeric uid fields from legacy clients', async () => {
  const { handler } = await setup();
  const reg = await register(handler, 'numericuiduser', 'password123');
  assert.equal(reg.body.retcode, 0);
  const uid = reg.body.data.uid;

  const login = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/login',
    body: { account: 'numericuiduser', password: 'password123', is_crypto: false },
  });
  assert.equal(login.body.retcode, 0);
  const token = login.body.data.account.token;

  const verify = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/mdk/shield/api/verify',
    body: { uid: Number(uid), token },
  });
  assert.equal(verify.body.retcode, 0, JSON.stringify(verify.body));

  const combo = await callHandler(handler, {
    method: 'POST',
    path: '/hk4e_global/combo/granter/login/v2/login',
    body: {
      app_id: 4,
      channel_id: 1,
      data: JSON.stringify({ uid: Number(uid), token, guest: false }),
    },
  });
  assert.equal(combo.body.retcode, 0, JSON.stringify(combo.body));
});
