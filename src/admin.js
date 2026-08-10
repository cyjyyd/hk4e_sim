'use strict';

const { config, resolve } = require('./config');
const { createStore } = require('./store');
const { hashPassword } = require('./password');
const { hashToken } = require('./token-utils');
const { allocateUid } = require('./uid');
const { createGameDb } = require('./game-db');
const { createInviteBatch } = require('./invite-code');
const crypto = require('crypto');

async function main() {
  const [action, username, password] = process.argv.slice(2);
  const store = await createStore(config);
  await store.init();
  const gameDb = createGameDb(config, resolve('.'));
  await gameDb.init();

  if (action === 'create') {
    if (!username || !password) {
      console.error('usage: node src/admin.js create <username> <password>');
      process.exit(1);
    }
    if (await store.getAccountByName(username)) {
      console.error(`account ${username} already exists`);
      process.exit(1);
    }
    const uid = await allocateUid({ accountStore: store, gameDb });
    await gameDb.reservePlayerUid(uid);
    let account;
    try {
      account = await store.createAccount({
        id: uid,
        username,
        passwordHash: hashPassword(password),
      });
    } catch (e) {
      await gameDb.deleteReservation(uid).catch(() => {});
      throw e;
    }
    console.log(`created account uid=${account.id} username=${account.username}`);
  } else if (action === 'set-password') {
    if (!username || !password) {
      console.error('usage: node src/admin.js set-password <username> <password>');
      process.exit(1);
    }
    const account = await store.getAccountByName(username);
    if (!account) {
      console.error(`account ${username} not found`);
      process.exit(1);
    }
    account.passwordHash = hashPassword(password);
    await store.updateAccount(account);
    console.log(`updated password for ${username} (uid=${account.id})`);
  } else if (action === 'delete') {
    if (!username) {
      console.error('usage: node src/admin.js delete <username>');
      process.exit(1);
    }
    const account = await store.getAccountByName(username);
    if (!account) {
      console.error(`account ${username} not found`);
      process.exit(1);
    }
    await store.removeAccount(account.id);
    await gameDb.deleteReservation(account.id);
    console.log(`deleted account ${username} (uid=${account.id}) and t_player_uid reservation`);
  } else if (action === 'approve-admin') {
    const code = username; // argv[2] is the pairing code for this command
    if (!code) {
      console.error('usage: node src/admin.js approve-admin <pairing-code> [--role admin|superadmin|auditor]');
      process.exit(1);
    }
    const roleIndex = process.argv.indexOf('--role');
    const role = roleIndex >= 0 ? process.argv[roleIndex + 1] : 'admin';
    if (!['admin', 'superadmin', 'auditor'].includes(role)) {
      console.error('invalid role, use admin/superadmin/auditor');
      process.exit(1);
    }
    const pending = await store.getAdminPendingByCode(code);
    if (!pending || pending.expiresAt <= Date.now()) {
      console.error('pairing code invalid or expired');
      process.exit(1);
    }
    await store.createAdmin({
      username: pending.username,
      passwordHash: pending.passwordHash,
      role,
    });
    await store.removeAdminPending(pending.username);
    if (typeof store.addAudit === 'function') {
      await store.addAudit({
        action: 'admin_approved',
        targetUid: null,
        detail: { username: pending.username, role },
      }).catch(() => {});
    }
    console.log(`approved admin ${pending.username} (role=${role})`);
  } else if (action === 'admins') {
    const admins = await store.listAdmins();
    for (const admin of admins) {
      console.log(`username=${admin.username} role=${admin.role}`);
    }
    console.log(`total=${admins.length}`);
  } else if (action === 'admin-set-role') {
    const target = username;
    const role = password;
    if (!target || !['admin', 'superadmin', 'auditor'].includes(role || '')) {
      console.error('usage: node src/admin.js admin-set-role <username> <admin|superadmin|auditor>');
      process.exit(1);
    }
    const admin = await store.getAdminByName(target);
    if (!admin) {
      console.error(`admin ${target} not found`);
      process.exit(1);
    }
    admin.role = role;
    await store.updateAdmin(admin);
    console.log(`updated ${target} role -> ${role}`);
  } else if (action === 'admin-reset-password') {
    const target = username;
    const newPassword = password;
    if (!target || !newPassword) {
      console.error('usage: node src/admin.js admin-reset-password <username> <newpassword>');
      process.exit(1);
    }
    const admin = await store.getAdminByName(target);
    if (!admin) {
      console.error(`admin ${target} not found`);
      process.exit(1);
    }
    admin.passwordHash = hashPassword(newPassword);
    admin.failedLoginCount = 0;
    admin.lockUntil = 0;
    admin.lockLevel = 0;
    await store.updateAdmin(admin);
    console.log(`reset password for admin ${target}`);
  } else if (action === 'admin-delete') {
    const target = username;
    if (!target) {
      console.error('usage: node src/admin.js admin-delete <username>');
      process.exit(1);
    }
    await store.removeAdmin(target).catch(() => {});
    console.log(`deleted admin ${target}`);
  } else if (action === 'password-reset-link') {
    const email = username;
    if (!email) {
      console.error('usage: node src/admin.js password-reset-link <email>');
      process.exit(1);
    }
    const account = await store.getAccountByEmail(email);
    if (!account) {
      console.error(`no account with email ${email}`);
      process.exit(1);
    }
    const token = crypto.randomBytes(32).toString('hex');
    await store.createPasswordReset({
      tokenHash: hashToken(token),
      uid: account.id,
      expiresAt: Date.now() + 30 * 60 * 1000,
    });
    const host =
      (config.server && config.server.accessAddress) ||
      (config.turnstile && config.turnstile.hostname) ||
      'localhost';
    console.log(`reset link: https://${host}/account/reset-password?token=${token}`);
  } else if (action === 'invite-generate') {
    const count = Math.max(1, Number(process.argv[3]) || 1);
    const ttlIndex = process.argv.indexOf('--ttl');
    const ttlDays = ttlIndex >= 0 ? Number(process.argv[ttlIndex + 1]) || 30 : 30;
    const maxIndex = process.argv.indexOf('--max-uses');
    const maxUses = maxIndex >= 0 ? Math.max(1, Number(process.argv[maxIndex + 1]) || 1) : 1;
    const noteIndex = process.argv.indexOf('--note');
    const note = noteIndex >= 0 ? process.argv.slice(noteIndex + 1).join(' ') : null;
    const codes = await createInviteBatch({ store, config, count, ttlDays, maxUses, note, createdBy: 'cli' });
    for (const code of codes) console.log(code);
    if (typeof store.addAudit === 'function') {
      await store.addAudit({
        action: 'invite_generate',
        targetUid: null,
        detail: { count: codes.length, ttlDays, maxUses, note },
      }).catch(() => {});
    }
    console.log(`generated=${codes.length}`);
  } else if (action === 'invite-list') {
    const invites = await store.listInviteCodes();
    for (const inv of invites) {
      console.log(
        `hash=${String(inv.codeHash).slice(0, 12)} status=${inv.status} used=${inv.usedCount}/${inv.maxUses} ` +
          `expires=${new Date(inv.expiresAt).toISOString()} note=${inv.note || ''} usedBy=${(inv.usedBy || []).join(',')}`
      );
    }
    console.log(`total=${invites.length}`);
  } else if (action === 'invite-revoke') {
    const code = username; // argv[2]
    if (!code) {
      console.error('usage: node src/admin.js invite-revoke <code>');
      process.exit(1);
    }
    await store.revokeInvite(hashToken(code));
    console.log(`revoked invite ${code}`);
  } else if (action === 'list') {
    const accounts = await store.listAccounts();
    for (const account of accounts) {
      console.log(
        `uid=${account.id} username=${account.username} password_set=${!!account.passwordHash} email=${account.email || ''}`
      );
    }
    console.log(`total=${accounts.length}`);
  } else {
    console.error('usage: node src/admin.js <create|set-password> ...');
    process.exit(1);
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
