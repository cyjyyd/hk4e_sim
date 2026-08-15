'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { config } = require('../src/config');
const { MySQLStore } = require('../src/store-mysql');
const { hashToken } = require('../src/token-utils');

async function tryInit() {
  const store = new MySQLStore(config.mysql || {});
  try {
    await store.init();
    return store;
  } catch (e) {
    try {
      await store.close();
    } catch (e2) {
      // ignore
    }
    return null;
  }
}

test('MySQL store supports full account/admin/session/audit flows', async (t) => {
  const store = await tryInit();
  if (!store) {
    t.skip('MySQL store is not available (config.mysql missing or unreachable)');
    return;
  }

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const username = `mysql_test_${suffix}`;
  const email = `${username}@example.test`;
  const uid = Number('900000000') + (Date.now() % 1000000);
  const adminName = `mysql_admin_${suffix}`;
  const pendingName = `mysql_pending_${suffix}`;

  try {
    const acct = await store.createAccount({
      id: uid,
      username,
      passwordHash: 'scrypt$test',
      email,
      reservedPlayerId: uid,
    });
    assert.equal(acct.username, username);
    assert.equal((await store.getAccountByName(username)).id, String(uid));
    assert.equal((await store.getAccountByEmail(email)).id, String(uid));

    acct.failedLoginCount = 2;
    acct.lockUntil = Date.now() + 60000;
    acct.lockLevel = 1;
    acct.banUntil = Date.now() + 60000;
    acct.banReason = 'test';
    acct.cheatCount = 1;
    acct.boundDevices = [{ id: 'dev1' }];
    acct.sessionKeyExpiresAt = Date.now() + 3600000;
    acct.sessionKey = hashToken('session-token');
    acct.token = hashToken('combo-token');
    await store.updateAccount(acct);

    const reloaded = await store.getAccountById(uid);
    assert.equal(reloaded.failedLoginCount, 2);
    assert.equal(reloaded.lockLevel, 1);
    assert.ok(reloaded.lockUntil > Date.now());
    assert.ok(reloaded.banUntil > Date.now());
    assert.equal(reloaded.cheatCount, 1);
    assert.equal(reloaded.boundDevices.length, 1);
    assert.ok(reloaded.sessionKeyExpiresAt > Date.now());

    await store.setSetting('mysql_test', { ok: true });
    assert.deepEqual(await store.getSetting('mysql_test'), { ok: true });

    const invite = await store.createInviteCode({
      codeHash: hashToken('invite123'),
      maxUses: 2,
      expiresAt: Date.now() + 60000,
    });
    assert.equal(await store.markInviteUsed(invite.codeHash, uid), true);
    assert.equal((await store.getInviteByCodeHash(invite.codeHash)).usedCount, 1);

    await store.upsertEmailVerification(email, {
      codeHash: hashToken('123456'),
      expiresAt: Date.now() + 60000,
      purpose: 'register',
    });
    await store.updateEmailVerification(email, { attempts: 1 });
    assert.equal((await store.getEmailVerification(email)).attempts, 1);

    await store.upsertLoginCode(username, {
      codeHash: hashToken('login-code'),
      expiresAt: Date.now() + 60000,
      uid,
    });
    const consumed = await store.consumeLoginCode(username, 'login-code');
    assert.equal(consumed.ok, true);
    assert.equal(consumed.uid, String(uid));

    const admin = await store.createAdmin({
      username: adminName,
      passwordHash: 'scrypt$admin',
      role: 'superadmin',
    });
    await store.createAdminPending({
      username: pendingName,
      passwordHash: 'scrypt$pending',
      role: 'admin',
      code: 'pair123',
      expiresAt: Date.now() + 60000,
    });
    assert.equal((await store.getAdminByName(adminName)).role, 'superadmin');
    assert.equal((await store.getAdminPendingByCode('pair123')).username, pendingName);

    await store.createAdminSession({
      token: 'admin-token',
      adminUsername: adminName,
      expiresAt: Date.now() + 60000,
    });
    assert.equal((await store.getAdminSession('admin-token')).adminUsername, adminName);
    const [adminSessionRows] = await store.pool.query(
      'SELECT token FROM sdk_admin_sessions WHERE admin_username = ?',
      [adminName]
    );
    assert.match(adminSessionRows[0].token, /^sha256\$/);
    assert.equal(adminSessionRows[0].token, hashToken('admin-token'));

    await store.createWebSession({ token: 'web-token', uid, expiresAt: Date.now() + 60000 });
    assert.equal((await store.getWebSession('web-token')).uid, String(uid));
    const [webSessionRows] = await store.pool.query(
      'SELECT token FROM sdk_web_sessions WHERE uid = ?',
      [String(uid)]
    );
    assert.match(webSessionRows[0].token, /^sha256\$/);
    assert.equal(webSessionRows[0].token, hashToken('web-token'));

    await store.createPasswordReset({
      tokenHash: hashToken('reset'),
      uid,
      expiresAt: Date.now() + 60000,
    });
    assert.equal((await store.getPasswordReset(hashToken('reset'))).uid, String(uid));

    await store.addAudit({
      action: 'mysql_test',
      targetUid: uid,
      detail: { ok: true },
      ip: '127.0.0.1',
      at: new Date().toISOString(),
    });
    assert.ok((await store.listAudit()).some((a) => a.action === 'mysql_test'));
  } finally {
    try {
      await store.pool.query('DELETE FROM sdk_accounts WHERE id = ?', [uid]);
      await store.pool.query('DELETE FROM sdk_admins WHERE username = ?', [adminName]);
      await store.pool.query('DELETE FROM sdk_admin_pending WHERE username = ?', [pendingName]);
      await store.pool.query('DELETE FROM sdk_admin_sessions WHERE token IN (?, ?)', [
        'admin-token',
        hashToken('admin-token'),
      ]);
      await store.pool.query('DELETE FROM sdk_web_sessions WHERE token IN (?, ?)', [
        'web-token',
        hashToken('web-token'),
      ]);
      await store.pool.query('DELETE FROM sdk_password_resets WHERE token_hash = ?', [hashToken('reset')]);
      await store.pool.query('DELETE FROM sdk_audit_logs WHERE action = ?', ['mysql_test']);
      await store.pool.query('DELETE FROM sdk_settings WHERE `key` = ?', ['mysql_test']);
      await store.pool.query('DELETE FROM sdk_invite_codes WHERE code_hash = ?', [hashToken('invite123')]);
      await store.pool.query('DELETE FROM sdk_email_verifications WHERE email = ?', [email]);
      await store.close();
    } catch (e) {
      // Best-effort cleanup; do not hide the original assertion failure.
    }
  }
});

test('MySQL store migrates plaintext session rows to hashes', async (t) => {
  const store = await tryInit();
  if (!store) {
    t.skip('MySQL store is not available (config.mysql missing or unreachable)');
    return;
  }

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const adminName = `mysql_plain_admin_${suffix}`;
  const plainToken = `mysql-plain-admin-${suffix}`;
  const uid = String(Number('900000000') + (Date.now() % 1000000));
  try {
    await store.pool.query(
      'INSERT INTO sdk_admin_sessions (token, admin_username, expires_at, created_at) VALUES (?, ?, ?, NOW())',
      [plainToken, adminName, Date.now() + 60000]
    );
    await store.pool.query(
      'INSERT INTO sdk_web_sessions (token, uid, expires_at, created_at) VALUES (?, ?, ?, NOW())',
      [plainToken, uid, Date.now() + 60000]
    );
    await store.normalizeSessions();

    const [adminRows] = await store.pool.query(
      'SELECT token FROM sdk_admin_sessions WHERE admin_username = ?',
      [adminName]
    );
    assert.equal(adminRows.length, 1);
    assert.equal(adminRows[0].token, hashToken(plainToken));
    assert.equal((await store.getAdminSession(plainToken)).adminUsername, adminName);

    const [webRows] = await store.pool.query(
      'SELECT token FROM sdk_web_sessions WHERE uid = ? AND token = ?',
      [uid, hashToken(plainToken)]
    );
    assert.equal(webRows.length, 1);
    assert.equal((await store.getWebSession(plainToken)).uid, uid);
  } finally {
    try {
      await store.pool.query('DELETE FROM sdk_admin_sessions WHERE token IN (?, ?)', [
        plainToken,
        hashToken(plainToken),
      ]);
      await store.pool.query('DELETE FROM sdk_web_sessions WHERE token IN (?, ?)', [
        plainToken,
        hashToken(plainToken),
      ]);
      await store.close();
    } catch (e) {
      // Best-effort cleanup; do not hide the original assertion failure.
    }
  }
});
