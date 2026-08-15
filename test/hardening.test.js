'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { hashPassword, verifyPassword } = require('../src/password');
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
