'use strict';

const baseTest = require('node:test');
const { keysAvailable } = require('../test-support/keys-available');
const test = keysAvailable ? baseTest : baseTest.skip;
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const { config } = require('../src/config');
const { createStore } = require('../src/store');
const { loadKeys } = require('../src/crypto-utils');
const { createRouter } = require('../src/routes');
const { CfAccessVerifier, jwkToPem } = require('../src/cf-access');

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function makeJwt({ kid, aud, exp, nbf, iss, privateKey, alg = 'RS256' }) {
  const header = b64url(JSON.stringify({ alg, kid }));
  const payload = b64url(
    JSON.stringify({
      aud,
      exp: exp || Math.floor(Date.now() / 1000) + 300,
      nbf: nbf === undefined ? Math.floor(Date.now() / 1000) - 10 : nbf,
      iss,
    })
  );
  const signingInput = `${header}.${payload}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(signingInput), privateKey);
  return `${signingInput}.${b64url(sig)}`;
}

function makeReq(ip, headers) {
  return { socket: { remoteAddress: ip }, headers: headers || {} };
}

test('CF Access verifier accepts valid JWT with matching aud/iss/signature', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const certPem = publicKey.export({ type: 'spki', format: 'pem' });
  const verifier = new CfAccessVerifier({
    cloudflareAccess: {
      enabled: true,
      teamDomain: 'example.cloudflareaccess.com',
      aud: 'my-app-aud',
      certs: [{ kid: 'k1', cert: certPem }],
      allowInternal: false,
    },
  });
  const jwt = makeJwt({
    kid: 'k1',
    aud: 'my-app-aud',
    iss: 'https://example.cloudflareaccess.com',
    privateKey,
  });
  const result = await verifier.check(makeReq('203.0.113.10', { 'cf-access-jwt': jwt }));
  assert.deepEqual(result, { ok: true });
});

test('CF Access verifier accepts keys derived from JWK n/e (no x5c)', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  const verifier = new CfAccessVerifier({
    cloudflareAccess: {
      enabled: true,
      teamDomain: 'example.cloudflareaccess.com',
      aud: 'my-app-aud',
      certs: [{ kid: 'k1', cert: jwkToPem(jwk.n, jwk.e) }],
      allowInternal: false,
    },
  });
  const jwt = makeJwt({
    kid: 'k1',
    aud: 'my-app-aud',
    iss: 'https://example.cloudflareaccess.com',
    privateKey,
  });
  const result = await verifier.check(makeReq('203.0.113.10', { 'cf-access-jwt': jwt }));
  assert.deepEqual(result, { ok: true });
});

test('CF Access verifier accepts JWT from Cf-Access-Jwt-Assertion header', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const certPem = publicKey.export({ type: 'spki', format: 'pem' });
  const verifier = new CfAccessVerifier({
    cloudflareAccess: {
      enabled: true,
      teamDomain: 'example.cloudflareaccess.com',
      aud: 'my-app-aud',
      certs: [{ kid: 'k1', cert: certPem }],
      allowInternal: false,
    },
  });
  const jwt = makeJwt({
    kid: 'k1',
    aud: 'my-app-aud',
    iss: 'https://example.cloudflareaccess.com',
    privateKey,
  });
  const result = await verifier.check(makeReq('203.0.113.10', { 'cf-access-jwt-assertion': jwt }));
  assert.deepEqual(result, { ok: true });
});

test('CF Access verifier rejects wrong aud, expired JWT, and missing headers', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const certPem = publicKey.export({ type: 'spki', format: 'pem' });
  const verifier = new CfAccessVerifier({
    cloudflareAccess: {
      enabled: true,
      teamDomain: 'example.cloudflareaccess.com',
      aud: 'my-app-aud',
      certs: [{ kid: 'k1', cert: certPem }],
      allowInternal: false,
    },
  });
  const now = Math.floor(Date.now() / 1000);
  const wrongAud = makeJwt({
    kid: 'k1', aud: 'other-aud', iss: 'https://example.cloudflareaccess.com', privateKey,
  });
  assert.equal((await verifier.check(makeReq('203.0.113.10', { 'cf-access-jwt': wrongAud }))).ok, false);

  const expired = makeJwt({
    kid: 'k1', aud: 'my-app-aud', iss: 'https://example.cloudflareaccess.com',
    exp: now - 10, nbf: now - 100, privateKey,
  });
  assert.equal((await verifier.check(makeReq('203.0.113.10', { 'cf-access-jwt': expired }))).ok, false);

  assert.equal((await verifier.check(makeReq('203.0.113.10', {}))).ok, false);
});

test('CF Access service token mode validates client id/secret', async () => {
  const verifier = new CfAccessVerifier({
    cloudflareAccess: {
      enabled: true,
      serviceTokenClientId: 'token-id',
      serviceTokenClientSecret: 'token-secret',
      allowInternal: false,
    },
  });
  const ok = await verifier.check(
    makeReq('203.0.113.10', { 'cf-access-client-id': 'token-id', 'cf-access-client-secret': 'token-secret' })
  );
  assert.deepEqual(ok, { ok: true });
  const bad = await verifier.check(
    makeReq('203.0.113.10', { 'cf-access-client-id': 'token-id', 'cf-access-client-secret': 'wrong' })
  );
  assert.equal(bad.ok, false);
});

test('CF Access internal IP bypass works when allowInternal=true', async () => {
  const verifier = new CfAccessVerifier({
    cloudflareAccess: { enabled: true, allowInternal: true },
  });
  assert.deepEqual(await verifier.check(makeReq('192.168.1.20', {})), { ok: true });
  assert.equal((await verifier.check(makeReq('203.0.113.20', {}))).ok, false);
});

test('internal bypass does not apply to cloudflared-proxied requests', async () => {
  const verifier = new CfAccessVerifier({
    cloudflareAccess: { enabled: true, allowInternal: true },
  });
  // cloudflared connects from loopback but carries CF headers; must not bypass.
  const proxied = await verifier.check(makeReq('127.0.0.1', { 'cf-connecting-ip': '1.2.3.4' }));
  assert.equal(proxied.ok, false);
  const proxiedXff = await verifier.check(makeReq('::1', { 'x-forwarded-for': '1.2.3.4' }));
  assert.equal(proxiedXff.ok, false);
  // Direct loopback access without CF headers still bypasses.
  assert.deepEqual(await verifier.check(makeReq('127.0.0.1', {})), { ok: true });
});

test('CF Access verifier is a no-op when disabled', async () => {
  const verifier = new CfAccessVerifier({ cloudflareAccess: { enabled: false } });
  assert.deepEqual(await verifier.check(makeReq('203.0.113.20', {})), { ok: true });
});

test('router enforces CF Access on /admin and allows internal IPs when configured', async () => {
  fs.rmSync('/tmp/sdk-proto-test-cf-accounts.json', { force: true });
  fs.rmSync('/tmp/sdk-proto-test-cf-accounts-settings.json', { force: true });
  const store = await createStore({ store: { type: 'file', path: '/tmp/sdk-proto-test-cf-accounts.json' } });
  await store.init();
  const keys = loadKeys(require('../src/config').resolve('./keys'));
  const testConfig = {
    ...config,
    redis: { ...(config.redis || {}), enabled: false },
    turnstile: { ...(config.turnstile || {}), enabled: false },
    cloudflareAccess: { enabled: true, allowInternal: true },
  };
  const gameDb = {
    async isUidTaken() { return false; },
    async reservePlayerUid() {},
    async deleteReservation() {},
    async syncBan() {},
    async syncUnban() {},
  };
  const handler = createRouter({ config: testConfig, store, keys, state: { onlineCount: 0 }, gameDb, redis: null });

  const deniedReq = new EventEmitter();
  deniedReq.method = 'GET';
  deniedReq.url = '/admins/login';
  deniedReq.socket = { remoteAddress: '203.0.113.10' };
  deniedReq.headers = {};
  process.nextTick(() => deniedReq.emit('end'));
  const deniedRes = {
    statusCode: 0,
    body: '',
    writeHead(s, h) { this.statusCode = s; Object.assign(this, h || {}); },
    end(c) { this.body += c || ''; },
  };
  await handler(deniedReq, deniedRes);
  assert.equal(deniedRes.statusCode, 403);

  const mi18nReq = new EventEmitter();
  mi18nReq.method = 'GET';
  mi18nReq.url = '/admin/mi18n/plat_oversea/version';
  mi18nReq.socket = { remoteAddress: '203.0.113.10' };
  mi18nReq.headers = {};
  process.nextTick(() => mi18nReq.emit('end'));
  const mi18nRes = {
    statusCode: 0,
    body: '',
    writeHead(s, h) { this.statusCode = s; Object.assign(this, h || {}); },
    end(c) { this.body += c || ''; },
  };
  await handler(mi18nReq, mi18nRes);
  assert.notEqual(mi18nRes.statusCode, 403); // game webstatic endpoint stays open

  const legacyReq = new EventEmitter();
  legacyReq.method = 'GET';
  legacyReq.url = '/admin';
  legacyReq.socket = { remoteAddress: '203.0.113.10' };
  legacyReq.headers = {};
  process.nextTick(() => legacyReq.emit('end'));
  const legacyRes = {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(s, h) { this.statusCode = s; Object.assign(this.headers, h || {}); },
    end(c) { this.body += c || ''; },
  };
  await handler(legacyReq, legacyRes);
  assert.equal(legacyRes.statusCode, 301);
  assert.equal(legacyRes.headers['Location'] || legacyRes.headers.location, '/admins');

  const internalReq = new EventEmitter();
  internalReq.method = 'GET';
  internalReq.url = '/admins/login';
  internalReq.socket = { remoteAddress: '127.0.0.1' };
  internalReq.headers = {};
  process.nextTick(() => internalReq.emit('end'));
  const internalRes = {
    statusCode: 0,
    body: '',
    writeHead(s, h) { this.statusCode = s; Object.assign(this, h || {}); },
    end(c) { this.body += c || ''; },
  };
  await handler(internalReq, internalRes);
  assert.equal(internalRes.statusCode, 200);

  if (typeof store.close === 'function') await store.close();
});
