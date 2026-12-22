'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const { hashPassword, hashPasswordAsync, verifyPassword, verifyPasswordAsync } = require('../src/password');
const { decryptPassword } = require('../src/crypto-utils');
const { escapeHtml } = require('../src/html-escape');
const { isReadOnlySql, redactSecrets } = require('../gm/gm-core');
const { CfAccessVerifier } = require('../src/cf-access');
const { resetPasswordPage } = require('../src/account-pages');
const { hashToken, isHashed, safeEqual, verifyToken } = require('../src/token-utils');
const { SQLiteStore } = require('../src/store-sqlite');
const { AntiCheatWatcher } = require('../src/anti-cheat-watcher');
const { RateLimiter } = require('../src/rate-limit');

const root = path.join(__dirname, '..');

test('password hashing rejects empty input and verifies valid hashes', () => {
  const stored = hashPassword('S3cret-密码123');
  assert.equal(verifyPassword('S3cret-密码123', stored), true);
  assert.equal(verifyPassword('wrong-password', stored), false);
  assert.throws(() => hashPassword(''), TypeError);
  assert.throws(() => hashPassword(123), TypeError);
  assert.equal(verifyPassword('', stored), false);
  assert.equal(verifyPassword(null, stored), false);
});

test('password verification rejects malformed scrypt hashes without throwing', () => {
  // N must be a power of two.
  assert.equal(verifyPassword('x', 'scrypt$3$8$1$c2FsdA==$AAAA'), false);
  // Empty salt or digest.
  assert.equal(verifyPassword('x', 'scrypt$16384$8$1$$AAAA'), false);
  assert.equal(verifyPassword('x', 'scrypt$16384$8$1$c2FsdA==$'), false);
  // Oversized digest must be rejected before allocation.
  const huge = Buffer.alloc(256, 1).toString('base64');
  assert.equal(verifyPassword('x', `scrypt$16384$8$1$c2FsdA==$${huge}`), false);
  // Wrong shape.
  assert.equal(verifyPassword('x', 'scrypt$16384$8'), false);
});

test('legacy plaintext password comparison is timing-safe and length-safe', () => {
  assert.equal(verifyPassword('legacy-pass', 'legacy-pass'), true);
  assert.equal(verifyPassword('legacy-pass', 'legacy-passx'), false);
  assert.equal(verifyPassword('legacy-pass', 'legacy-pas'), false);
  assert.equal(verifyPassword('legacy-pass', 42), false);
});

test('token utilities hash, legacy-verify and compare without leaking length errors', () => {
  const stored = hashToken('sdk-token');
  assert.ok(isHashed(stored));
  assert.equal(verifyToken('sdk-token', stored), true);
  assert.equal(verifyToken('wrong-token', stored), false);
  assert.equal(verifyToken('legacy-token', 'legacy-token'), true);
  assert.equal(verifyToken('legacy-token', 'legacy-tokenx'), false);
  assert.equal(verifyToken('a', 'b'), false);
  assert.equal(safeEqual('same', 'same'), true);
  assert.equal(safeEqual('same', 'different'), false);
  assert.equal(safeEqual(1, '1'), false);
});

test('environment overrides materialize missing config sections', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-config-env-'));
  const cfgPath = path.join(dir, 'minimal-config.json');
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({ server: { bindAddress: '127.0.0.1', bindPort: 0 } })
  );
  const script = [
    `const { config } = require(${JSON.stringify(path.join(root, 'src/config.js'))});`,
    'process.stdout.write(JSON.stringify({',
    '  log: config.log,',
    '  turnstile: config.turnstile,',
    '  mysql: config.mysql,',
    '  email: config.email,',
    '  muip: config.muip,',
    '  cloudflareAccess: config.cloudflareAccess,',
    '  maintenance: config.maintenance,',
    '}));',
  ].join('\n');
  try {
    const out = execFileSync(process.execPath, ['-e', script], {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        SDK_CONFIG_PATH: cfgPath,
        SDK_LOG_LEVEL: 'debug',
        SDK_TURNSTILE_ENABLED: 'true',
        SDK_MYSQL_HOST: 'db.internal',
        SDK_SMTP_PORT: '2525',
        SDK_RESEND_API_KEY: 're_env',
        SDK_MUIP_SIGN_SECRET: 'muip-env-secret',
        SDK_CF_ACCESS_ENABLED: 'true',
        SDK_MAINTENANCE_ENABLED: 'true',
      },
    });
    const cfg = JSON.parse(out.toString('utf8'));
    assert.equal(cfg.log.level, 'debug');
    assert.equal(cfg.turnstile.enabled, true);
    assert.equal(cfg.mysql.host, 'db.internal');
    assert.equal(cfg.email.smtp.port, 2525);
    assert.equal(cfg.email.resend.apiKey, 're_env');
    assert.equal(cfg.muip.signSecret, 'muip-env-secret');
    assert.equal(cfg.cloudflareAccess.enabled, true);
    assert.equal(cfg.maintenance.enabled, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SQLite store hashes session tokens at rest and migrates plaintext rows', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-session-hash-'));
  const store = new SQLiteStore(path.join(dir, 'accounts.db'));
  try {
    await store.init();
    const now = Date.now();
    store.db
      .prepare('INSERT INTO admin_sessions (token, admin_username, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run('legacy-admin-token', 'root', now + 60000, new Date(now).toISOString());
    store.db
      .prepare('INSERT INTO web_sessions (token, uid, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run('legacy-web-token', '900000001', now + 60000, new Date(now).toISOString());

    await store.normalizeSessions();

    const adminRow = store.db.prepare('SELECT token FROM admin_sessions WHERE admin_username = ?').get('root');
    assert.equal(adminRow.token, hashToken('legacy-admin-token'));
    const webRow = store.db.prepare('SELECT token FROM web_sessions WHERE uid = ?').get('900000001');
    assert.equal(webRow.token, hashToken('legacy-web-token'));

    await store.createAdminSession({ token: 'fresh-admin-token', adminUsername: 'root', expiresAt: now + 60000 });
    const freshRow = store.db
      .prepare('SELECT token FROM admin_sessions WHERE token = ?')
      .get(hashToken('fresh-admin-token'));
    assert.ok(freshRow);
    assert.equal(freshRow.token, hashToken('fresh-admin-token'));
    assert.ok((await store.getAdminSession('fresh-admin-token')).adminUsername);
    assert.equal(await store.getAdminSession('plain-fresh-admin-token'), null);
  } finally {
    await store.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('anti-cheat watcher clamps chunk size and poll interval', () => {
  const make = (overrides) =>
    new AntiCheatWatcher({
      config: { antiCheatWatcher: overrides },
      store: {},
      root: '/',
      gameDb: null,
      log: { log() {}, error() {} },
    });
  assert.equal(make({ maxChunkBytes: 0 }).maxChunkBytes, 16 * 1024 * 1024);
  assert.equal(make({ maxChunkBytes: -5 }).maxChunkBytes, 16 * 1024 * 1024);
  assert.equal(make({ maxChunkBytes: 0.5 }).maxChunkBytes, 16 * 1024 * 1024);
  assert.equal(make({ maxChunkBytes: 4096 }).maxChunkBytes, 4096);
  assert.equal(make({ pollIntervalMs: 100 }).pollIntervalMs, 30000);
  assert.equal(make({ pollIntervalMs: 5000 }).pollIntervalMs, 5000);
});

test('memory rate limiter cleans stale buckets', () => {
  const limiter = new RateLimiter();
  limiter.hit('ip-a', 5, 60000);
  limiter.hit('ip-b', 5, 60000);
  assert.equal(limiter.buckets.size, 2);
  limiter.cleanup(0);
  assert.equal(limiter.buckets.size, 0);
});

test('async password hashing matches the sync verifier', async () => {
  const stored = await hashPasswordAsync('Async-密码123');
  assert.equal(await verifyPasswordAsync('Async-密码123', stored), true);
  assert.equal(await verifyPasswordAsync('wrong-password', stored), false);
  assert.equal(verifyPassword('Async-密码123', stored), true);
});

test('RSA password decrypt fails closed instead of falling back to ciphertext', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const der = privateKey.export({ type: 'pkcs8', format: 'der' });
  const encrypted = crypto.publicEncrypt(
    { key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from('secret-pass', 'utf8')
  ).toString('base64');
  assert.equal(decryptPassword(encrypted, true, der), 'secret-pass');
  assert.equal(decryptPassword(Buffer.alloc(16, 7).toString('base64'), true, der), '');
  assert.equal(decryptPassword('plaintext', false, der), 'plaintext');
});

test('HTML escaping and reset page reject token injection', () => {
  assert.equal(escapeHtml(`"><script>alert(1)</script>`), '&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
  const html = resetPasswordPage('"><img src=x onerror=alert(1)>');
  assert.equal(html.includes('"><img'), false);
  assert.ok(html.includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'));
});

test('GM SQL helper only allows read-only statements', () => {
  assert.equal(isReadOnlySql('SELECT uid FROM t_player_uid'), true);
  assert.equal(isReadOnlySql('SHOW TABLES'), true);
  assert.equal(isReadOnlySql('SELECT * FROM t INTO OUTFILE "/tmp/x"'), false);
  assert.equal(isReadOnlySql('SELECT SLEEP(5)'), false);
  assert.equal(isReadOnlySql('SELECT 1; DROP TABLE t'), false);
  assert.equal(isReadOnlySql('DELETE FROM t'), false);
});

test('GM config redacts stored secrets', () => {
  const redacted = redactSecrets({
    muip: { signSecret: 'muip-secret' },
    mysql: { password: 'db-secret' },
    ssh: { password: 'ssh-secret' },
  });
  assert.equal(redacted.muip.signSecret, '********');
  assert.equal(redacted.mysql.password, '********');
  assert.equal(redacted.ssh.password, '********');
});

test('CF Access JWT without exp is rejected', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const certPem = publicKey.export({ type: 'spki', format: 'pem' });
  const verifier = new CfAccessVerifier({
    cloudflareAccess: {
      enabled: true,
      aud: 'my-app-aud',
      certs: [{ kid: 'k1', cert: certPem }],
      allowInternal: false,
    },
  });
  const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const header = b64url(JSON.stringify({ alg: 'RS256', kid: 'k1' }));
  const payload = b64url(JSON.stringify({ aud: 'my-app-aud' }));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey);
  const jwt = `${header}.${payload}.${b64url(sig)}`;
  const result = await verifier.check({
    socket: { remoteAddress: '203.0.113.10' },
    headers: { 'cf-access-jwt': jwt },
  });
  assert.equal(result.ok, false);
});

test('SQLite store can search accounts and consume password reset tokens once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-search-reset-'));
  const store = new SQLiteStore(path.join(dir, 'accounts.db'));
  try {
    await store.init();
    await store.createAccount({ id: 100000001, username: 'alpha', passwordHash: hashPassword('password123') });
    await store.createAccount({ id: 100000002, username: 'beta', passwordHash: hashPassword('password123') });
    const found = await store.searchAccounts('alp', 10);
    assert.equal(found.length, 1);
    assert.equal(found[0].username, 'alpha');
    await store.createPasswordReset({
      tokenHash: hashToken('reset-token'),
      uid: 100000001,
      expiresAt: Date.now() + 60000,
    });
    const first = await store.consumePasswordReset(hashToken('reset-token'));
    const second = await store.consumePasswordReset(hashToken('reset-token'));
    assert.equal(first.uid, '100000001');
    assert.equal(second, null);
  } finally {
    await store.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
