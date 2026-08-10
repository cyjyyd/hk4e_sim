'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { config, resolve } = require('../src/config');
const { MySQLStore } = require('../src/store-mysql');
const { loadKeys } = require('../src/crypto-utils');
const { createRouter } = require('../src/routes');

class FakeGameDb {
  constructor() {
    this.taken = new Set();
  }

  async isUidTaken(uid) {
    return this.taken.has(uid);
  }

  async reservePlayerUid(uid) {
    this.taken.add(uid);
  }

  async deleteReservation(uid) {
    this.taken.delete(uid);
  }

  async syncBan() {}

  async syncUnban() {}
}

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
  try {
    return { status: res.statusCode, headers: res.headers, body: JSON.parse(res.body) };
  } catch (e) {
    return { status: res.statusCode, headers: res.headers, body: res.body };
  }
}

test('server login flow works end-to-end with MySQL store', async (t) => {
  const store = new MySQLStore(config.mysql || {});
  try {
    await store.init();
  } catch (e) {
    await store.close().catch(() => {});
    t.skip('MySQL store is not available (config.mysql missing or unreachable)');
    return;
  }

  const keys = loadKeys(resolve('./keys'));
  const testConfig = {
    ...config,
    store: { type: 'mysql' },
    mysql: config.mysql,
    redis: { ...(config.redis || {}), enabled: false },
    turnstile: { ...(config.turnstile || {}), enabled: false },
    maintenance: { ...(config.maintenance || {}), enabled: false },
    cloudflareAccess: { ...(config.cloudflareAccess || {}), enabled: false },
    web: {
      ...(config.web || {}),
      registration: {
        ...((config.web && config.web.registration) || {}),
        mode: 'open',
        requireEmail: false,
        requireInviteCode: false,
      },
    },
  };
  const handler = createRouter({
    config: testConfig,
    store,
    keys,
    state: { onlineCount: 0 },
    gameDb: new FakeGameDb(),
    redis: null,
  });

  const username = `mysql_srv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    const page = await callHandler(handler, { method: 'GET', path: '/register' });
    const tokenMatch = /name="token" value="([a-f0-9]+)"/.exec(page.body);
    assert.ok(tokenMatch, 'registration token not found');

    const reg = await callHandler(handler, {
      method: 'POST',
      path: '/authentication/register',
      body: { username, password: 'password123', token: tokenMatch[1], website: '' },
    });
    assert.equal(reg.body.retcode, 0, JSON.stringify(reg.body));
    const uid = reg.body.data.uid;

    const login = await callHandler(handler, {
      method: 'POST',
      path: '/hk4e_global/mdk/shield/api/login',
      body: { account: username, password: 'password123', is_crypto: false },
    });
    assert.equal(login.body.retcode, 0, JSON.stringify(login.body));
    assert.ok(login.body.data.account.token);

    const verify = await callHandler(handler, {
      method: 'POST',
      path: '/hk4e_global/mdk/shield/api/verify',
      body: { uid, token: login.body.data.account.token },
    });
    assert.equal(verify.body.retcode, 0, JSON.stringify(verify.body));

    const combo = await callHandler(handler, {
      method: 'POST',
      path: '/hk4e_global/combo/granter/login/v2/login',
      body: {
        app_id: 4,
        channel_id: 1,
        data: JSON.stringify({ uid, token: login.body.data.account.token, guest: false }),
      },
    });
    assert.equal(combo.body.retcode, 0, JSON.stringify(combo.body));
    assert.ok(combo.body.data.combo_token);
  } finally {
    try {
      const account = await store.getAccountByName(username);
      if (account) await store.removeAccount(account.id);
    } catch (e) {
      // best-effort cleanup
    }
    await store.close().catch(() => {});
  }
});
