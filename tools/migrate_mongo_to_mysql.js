#!/usr/bin/env node
'use strict';

/**
 * Migrate SDK data from MongoDB (hk4e_sdk_gio) to MySQL (hk4e_sim).
 *
 * Usage:
 *   node tools/migrate_mongo_to_mysql.js [--drop] [--verify]
 *
 * --drop   Truncate all sdk_* tables before migrating (idempotent re-run).
 * --verify Compare Mongo documents with MySQL rows after migration.
 */

const crypto = require('crypto');
const { MongoClient } = require('mongodb');
const { config } = require('../src/config');
const { MySQLStore } = require('../src/store-mysql');

const DROP = process.argv.includes('--drop');
const VERIFY = process.argv.includes('--verify');
const VERIFY_ONLY = process.argv.includes('--verify-only');

const TABLES = [
  'sdk_accounts',
  'sdk_admins',
  'sdk_admin_pending',
  'sdk_admin_sessions',
  'sdk_web_sessions',
  'sdk_password_resets',
  'sdk_settings',
  'sdk_invite_codes',
  'sdk_email_verifications',
  'sdk_login_codes',
  'sdk_audit_logs',
];

function toMysqlDate(value) {
  const d = value instanceof Date ? value : new Date(value || Date.now());
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 19).replace('T', ' ');
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function toIso(value) {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toISOString().slice(0, 19) + 'Z';
}

function json(value, fallback = null) {
  if (value === undefined || value === null) return fallback;
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function parseMaybeJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch (e) {
    return value;
  }
}

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function canonical(obj) {
  return crypto.createHash('sha256').update(stableStringify(obj)).digest('hex');
}

async function connectMongo() {
  const mc = config.mongodb || {};
  const client = new MongoClient(mc.connectionUri || 'mongodb://localhost:27017', {
    serverSelectionTimeoutMS: 5000,
  });
  await client.connect();
  return client.db(mc.database || 'hk4e_sdk_gio');
}

async function truncateAll(pool) {
  await pool.query('SET FOREIGN_KEY_CHECKS = 0');
  for (const table of TABLES) {
    await pool.query(`TRUNCATE TABLE \`${table}\``);
  }
  await pool.query('SET FOREIGN_KEY_CHECKS = 1');
}

async function migrate(db, pool) {
  const counts = {};

  const accounts = await db.collection('accounts').find({}).toArray();
  const upsertAccountSql = `
    INSERT INTO sdk_accounts (
      id, username, password_hash, email, token, session_key, permissions,
      reserved_player_id, locale, failed_login_count, lock_level, lock_until,
      ban_until, ban_reason, ban_start_time, ban_end_time, is_banned, cheat_count,
      bound_devices, session_key_expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      username = VALUES(username), password_hash = VALUES(password_hash),
      email = VALUES(email), token = VALUES(token), session_key = VALUES(session_key),
      permissions = VALUES(permissions), reserved_player_id = VALUES(reserved_player_id),
      locale = VALUES(locale), failed_login_count = VALUES(failed_login_count),
      lock_level = VALUES(lock_level), lock_until = VALUES(lock_until),
      ban_until = VALUES(ban_until), ban_reason = VALUES(ban_reason),
      ban_start_time = VALUES(ban_start_time), ban_end_time = VALUES(ban_end_time),
      is_banned = VALUES(is_banned), cheat_count = VALUES(cheat_count),
      bound_devices = VALUES(bound_devices), session_key_expires_at = VALUES(session_key_expires_at),
      created_at = VALUES(created_at)
  `;
  for (const doc of accounts) {
    const banEnd = doc.banEndTime || doc.banUntil || 0;
    await pool.execute(upsertAccountSql, [
      String(doc._id),
      doc.username,
      doc.passwordHash || null,
      doc.email || '',
      doc.token || null,
      doc.sessionKey || null,
      json(doc.permissions, '[]'),
      doc.reservedPlayerId || 0,
      doc.locale || '',
      doc.failedLoginCount || 0,
      doc.lockLevel || 0,
      doc.lockUntil || 0,
      doc.banUntil || 0,
      doc.banReason || null,
      doc.banStartTime || 0,
      banEnd,
      doc.isBanned || (doc.banUntil && doc.banUntil > Date.now()) ? 1 : 0,
      doc.cheatCount || 0,
      json(doc.boundDevices, '[]'),
      doc.sessionKeyExpiresAt || 0,
      toMysqlDate(doc.createdAt),
    ]);
  }
  counts.accounts = accounts.length;

  const admins = await db.collection('admins').find({}).toArray();
  const upsertAdminSql = `
    INSERT INTO sdk_admins (username, password_hash, role, failed_login_count, lock_level, lock_until, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = VALUES(role),
      failed_login_count = VALUES(failed_login_count), lock_level = VALUES(lock_level),
      lock_until = VALUES(lock_until), created_at = VALUES(created_at)
  `;
  for (const doc of admins) {
    await pool.execute(upsertAdminSql, [
      doc.username || String(doc._id),
      doc.passwordHash,
      doc.role || 'admin',
      doc.failedLoginCount || 0,
      doc.lockLevel || 0,
      doc.lockUntil || 0,
      toMysqlDate(doc.createdAt),
    ]);
  }
  counts.admins = admins.length;

  const pending = await db.collection('admin_pending').find({}).toArray();
  const upsertPendingSql = `
    INSERT INTO sdk_admin_pending (username, password_hash, role, code, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = VALUES(role),
      code = VALUES(code), expires_at = VALUES(expires_at), created_at = VALUES(created_at)
  `;
  for (const doc of pending) {
    await pool.execute(upsertPendingSql, [
      doc.username || String(doc._id),
      doc.passwordHash,
      doc.role || 'admin',
      doc.code,
      doc.expiresAt,
      toMysqlDate(doc.createdAt),
    ]);
  }
  counts.admin_pending = pending.length;

  const adminSessions = await db.collection('admin_sessions').find({}).toArray();
  const upsertAdminSessionSql = `
    INSERT INTO sdk_admin_sessions (token, admin_username, expires_at, created_at)
    VALUES (?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE admin_username = VALUES(admin_username),
      expires_at = VALUES(expires_at), created_at = VALUES(created_at)
  `;
  for (const doc of adminSessions) {
    await pool.execute(upsertAdminSessionSql, [
      doc.token || String(doc._id),
      doc.adminUsername,
      doc.expiresAt,
      toMysqlDate(doc.createdAt),
    ]);
  }
  counts.admin_sessions = adminSessions.length;

  const webSessions = await db.collection('web_sessions').find({}).toArray();
  const upsertWebSessionSql = `
    INSERT INTO sdk_web_sessions (token, uid, expires_at, created_at)
    VALUES (?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE uid = VALUES(uid), expires_at = VALUES(expires_at),
      created_at = VALUES(created_at)
  `;
  for (const doc of webSessions) {
    await pool.execute(upsertWebSessionSql, [
      doc.token || String(doc._id),
      String(doc.uid),
      doc.expiresAt,
      toMysqlDate(doc.createdAt),
    ]);
  }
  counts.web_sessions = webSessions.length;

  const resets = await db.collection('password_resets').find({}).toArray();
  const upsertResetSql = `
    INSERT INTO sdk_password_resets (token_hash, uid, expires_at, created_at)
    VALUES (?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE uid = VALUES(uid), expires_at = VALUES(expires_at),
      created_at = VALUES(created_at)
  `;
  for (const doc of resets) {
    await pool.execute(upsertResetSql, [
      doc.tokenHash || String(doc._id),
      String(doc.uid),
      doc.expiresAt,
      toMysqlDate(doc.createdAt),
    ]);
  }
  counts.password_resets = resets.length;

  const settingsDocs = await db.collection('settings').find({}).toArray();
  const upsertSettingSql = `
    INSERT INTO sdk_settings (\`key\`, value, updated_at)
    VALUES (?, ?, ?)
    ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = VALUES(updated_at)
  `;
  for (const doc of settingsDocs) {
    await pool.execute(upsertSettingSql, [String(doc._id), json(doc.value), toMysqlDate(new Date())]);
  }
  counts.settings = settingsDocs.length;

  const invites = await db.collection('invite_codes').find({}).toArray();
  const upsertInviteSql = `
    INSERT INTO sdk_invite_codes (code_hash, max_uses, used_count, used_by, status, expires_at, created_by, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE max_uses = VALUES(max_uses), used_count = VALUES(used_count),
      used_by = VALUES(used_by), status = VALUES(status), expires_at = VALUES(expires_at),
      created_by = VALUES(created_by), note = VALUES(note), created_at = VALUES(created_at)
  `;
  for (const doc of invites) {
    await pool.execute(upsertInviteSql, [
      doc.codeHash || String(doc._id),
      doc.maxUses || 1,
      doc.usedCount || 0,
      json(doc.usedBy, '[]'),
      doc.status || 'unused',
      doc.expiresAt,
      doc.createdBy || null,
      doc.note || null,
      toMysqlDate(doc.createdAt),
    ]);
  }
  counts.invite_codes = invites.length;

  const verifications = await db.collection('email_verifications').find({}).toArray();
  const upsertVerificationSql = `
    INSERT INTO sdk_email_verifications (email, code_hash, expires_at, purpose, attempts, verified, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE code_hash = VALUES(code_hash), expires_at = VALUES(expires_at),
      purpose = VALUES(purpose), attempts = VALUES(attempts), verified = VALUES(verified),
      created_at = VALUES(created_at)
  `;
  for (const doc of verifications) {
    await pool.execute(upsertVerificationSql, [
      String(doc._id).toLowerCase(),
      doc.codeHash,
      doc.expiresAt,
      doc.purpose,
      doc.attempts || 0,
      doc.verified ? 1 : 0,
      toMysqlDate(doc.createdAt),
    ]);
  }
  counts.email_verifications = verifications.length;

  const loginCodes = await db.collection('login_codes').find({}).toArray();
  const upsertLoginCodeSql = `
    INSERT INTO sdk_login_codes (username, uid, code_hash, expires_at, created_at, used_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE uid = VALUES(uid), code_hash = VALUES(code_hash),
      expires_at = VALUES(expires_at), created_at = VALUES(created_at), used_at = VALUES(used_at)
  `;
  for (const doc of loginCodes) {
    await pool.execute(upsertLoginCodeSql, [
      doc.username || String(doc._id),
      String(doc.uid),
      doc.codeHash,
      doc.expiresAt,
      toMysqlDate(doc.createdAt),
      doc.usedAt ? toMysqlDate(doc.usedAt) : null,
    ]);
  }
  counts.login_codes = loginCodes.length;

  const auditDocs = await db.collection('audit_logs').find({}).toArray();
  const insertAuditSql = `
    INSERT INTO sdk_audit_logs (action, target_uid, detail, ip, at)
    VALUES (?, ?, ?, ?, ?)
  `;
  for (const doc of auditDocs) {
    await pool.execute(insertAuditSql, [
      doc.action,
      doc.targetUid !== undefined && doc.targetUid !== null ? String(doc.targetUid) : null,
      json(doc.detail),
      doc.ip || null,
      toMysqlDate(doc.at),
    ]);
  }
  counts.audit_logs = auditDocs.length;

  return counts;
}

async function verify(db, pool) {
  const errors = [];
  const checks = [];

  const mongoAccounts = await db.collection('accounts').find({}).sort({ _id: 1 }).toArray();
  const [mysqlAccounts] = await pool.query('SELECT * FROM sdk_accounts ORDER BY id');
  if (mongoAccounts.length !== mysqlAccounts.length) {
    errors.push(`accounts count mismatch: mongo=${mongoAccounts.length} mysql=${mysqlAccounts.length}`);
  }
  const accountKeys = [
    'id', 'username', 'passwordHash', 'email', 'token', 'sessionKey', 'permissions',
    'reservedPlayerId', 'locale', 'failedLoginCount', 'lockLevel', 'lockUntil',
    'banUntil', 'banReason', 'cheatCount', 'boundDevices', 'sessionKeyExpiresAt', 'createdAt',
  ];
  for (let i = 0; i < Math.max(mongoAccounts.length, mysqlAccounts.length); i++) {
    const m = mongoAccounts[i];
    const s = mysqlAccounts[i];
    if (!m || !s) {
      if (m || s) errors.push(`accounts row missing at index ${i}`);
      continue;
    }
    const mongoCanonical = {
      id: String(m._id), username: m.username, passwordHash: m.passwordHash || null,
      email: m.email || '', token: m.token || null, sessionKey: m.sessionKey || null,
      permissions: m.permissions || [], reservedPlayerId: m.reservedPlayerId || 0,
      locale: m.locale || '', failedLoginCount: m.failedLoginCount || 0,
      lockLevel: m.lockLevel || 0, lockUntil: m.lockUntil || 0,
      banUntil: m.banUntil || 0, banReason: m.banReason || null,
      cheatCount: m.cheatCount || 0, boundDevices: m.boundDevices || [],
      sessionKeyExpiresAt: m.sessionKeyExpiresAt || 0, createdAt: toIso(m.createdAt),
    };
    const mysqlCanonical = {
      id: String(s.id), username: s.username, passwordHash: s.password_hash,
      email: s.email || '', token: s.token || null, sessionKey: s.session_key || null,
      permissions: parseMaybeJson(s.permissions, []), reservedPlayerId: s.reserved_player_id || 0,
      locale: s.locale || '', failedLoginCount: s.failed_login_count || 0,
      lockLevel: s.lock_level || 0, lockUntil: s.lock_until || 0,
      banUntil: s.ban_until || 0, banReason: s.ban_reason || null,
      cheatCount: s.cheat_count || 0, boundDevices: parseMaybeJson(s.bound_devices, []),
      sessionKeyExpiresAt: s.session_key_expires_at || 0, createdAt: toIso(s.created_at),
    };
    for (const key of accountKeys) {
      const a = mongoCanonical[key];
      const b = mysqlCanonical[key];
      if (canonical(a) !== canonical(b)) {
        errors.push(`accounts[${m._id}].${key} mismatch: mongo=${JSON.stringify(a)} mysql=${JSON.stringify(b)}`);
      }
    }
  }
  checks.push('accounts');

  const adminPairs = [
    {
      name: 'admins', table: 'sdk_admins',
      mongoKey: (d) => d.username || String(d._id), mysqlKey: (r) => r.username,
      mongo: (d) => ({ username: d.username || String(d._id), passwordHash: d.passwordHash, role: d.role || 'admin', failedLoginCount: d.failedLoginCount || 0, lockLevel: d.lockLevel || 0, lockUntil: d.lockUntil || 0, createdAt: toIso(d.createdAt) }),
      mysql: (r) => ({ username: r.username, passwordHash: r.password_hash, role: r.role, failedLoginCount: r.failed_login_count, lockLevel: r.lock_level, lockUntil: r.lock_until, createdAt: toIso(r.created_at) }),
    },
    {
      name: 'admin_pending', table: 'sdk_admin_pending',
      mongoKey: (d) => d.username || String(d._id), mysqlKey: (r) => r.username,
      mongo: (d) => ({ username: d.username || String(d._id), passwordHash: d.passwordHash, role: d.role || 'admin', code: d.code, expiresAt: d.expiresAt, createdAt: toIso(d.createdAt) }),
      mysql: (r) => ({ username: r.username, passwordHash: r.password_hash, role: r.role, code: r.code, expiresAt: r.expires_at, createdAt: toIso(r.created_at) }),
    },
    {
      name: 'admin_sessions', table: 'sdk_admin_sessions',
      mongoKey: (d) => d.token || String(d._id), mysqlKey: (r) => r.token,
      mongo: (d) => ({ token: d.token || String(d._id), adminUsername: d.adminUsername, expiresAt: d.expiresAt, createdAt: toIso(d.createdAt) }),
      mysql: (r) => ({ token: r.token, adminUsername: r.admin_username, expiresAt: r.expires_at, createdAt: toIso(r.created_at) }),
    },
    {
      name: 'web_sessions', table: 'sdk_web_sessions',
      mongoKey: (d) => d.token || String(d._id), mysqlKey: (r) => r.token,
      mongo: (d) => ({ token: d.token || String(d._id), uid: String(d.uid), expiresAt: d.expiresAt, createdAt: toIso(d.createdAt) }),
      mysql: (r) => ({ token: r.token, uid: r.uid, expiresAt: r.expires_at, createdAt: toIso(r.created_at) }),
    },
    {
      name: 'password_resets', table: 'sdk_password_resets',
      mongoKey: (d) => d.tokenHash || String(d._id), mysqlKey: (r) => r.token_hash,
      mongo: (d) => ({ tokenHash: d.tokenHash || String(d._id), uid: String(d.uid), expiresAt: d.expiresAt, createdAt: toIso(d.createdAt) }),
      mysql: (r) => ({ tokenHash: r.token_hash, uid: r.uid, expiresAt: r.expires_at, createdAt: toIso(r.created_at) }),
    },
    {
      name: 'settings', table: 'sdk_settings',
      mongoKey: (d) => String(d._id), mysqlKey: (r) => r.key,
      mongo: (d) => ({ key: String(d._id), value: d.value }),
      mysql: (r) => ({ key: r.key, value: parseMaybeJson(r.value, r.value) }),
    },
    {
      name: 'invite_codes', table: 'sdk_invite_codes',
      mongoKey: (d) => d.codeHash || String(d._id), mysqlKey: (r) => r.code_hash,
      mongo: (d) => ({ codeHash: d.codeHash || String(d._id), maxUses: d.maxUses || 1, usedCount: d.usedCount || 0, usedBy: d.usedBy || [], status: d.status || 'unused', expiresAt: d.expiresAt, createdBy: d.createdBy || null, note: d.note || null, createdAt: toIso(d.createdAt) }),
      mysql: (r) => ({ codeHash: r.code_hash, maxUses: r.max_uses, usedCount: r.used_count, usedBy: parseMaybeJson(r.used_by, []), status: r.status, expiresAt: r.expires_at, createdBy: r.created_by, note: r.note, createdAt: toIso(r.created_at) }),
    },
    {
      name: 'email_verifications', table: 'sdk_email_verifications',
      mongoKey: (d) => String(d._id).toLowerCase(), mysqlKey: (r) => r.email,
      mongo: (d) => ({ email: String(d._id).toLowerCase(), codeHash: d.codeHash, expiresAt: d.expiresAt, purpose: d.purpose, attempts: d.attempts || 0, verified: !!d.verified, createdAt: toIso(d.createdAt) }),
      mysql: (r) => ({ email: r.email, codeHash: r.code_hash, expiresAt: r.expires_at, purpose: r.purpose, attempts: r.attempts, verified: !!r.verified, createdAt: toIso(r.created_at) }),
    },
    {
      name: 'login_codes', table: 'sdk_login_codes',
      mongoKey: (d) => d.username || String(d._id), mysqlKey: (r) => r.username,
      mongo: (d) => ({ username: d.username || String(d._id), uid: String(d.uid), codeHash: d.codeHash, expiresAt: d.expiresAt, createdAt: toIso(d.createdAt), usedAt: toIso(d.usedAt) }),
      mysql: (r) => ({ username: r.username, uid: r.uid, codeHash: r.code_hash, expiresAt: r.expires_at, createdAt: toIso(r.created_at), usedAt: toIso(r.used_at) }),
    },
  ];
  for (const pair of adminPairs) {
    const { name: mongoName, table, mongoKey, mysqlKey, mongo: mongoMapFn, mysql: mysqlMapFn } = pair;
    const mongoDocs = await db.collection(mongoName).find({}).toArray();
    const [mysqlRows] = await pool.query(`SELECT * FROM \`${table}\``);
    if (mongoDocs.length !== mysqlRows.length) {
      errors.push(`${mongoName} count mismatch: mongo=${mongoDocs.length} mysql=${mysqlRows.length}`);
    }
    const mongoMap = new Map(mongoDocs.map((d) => [String(mongoKey(d)), d]));
    const mysqlMap = new Map(mysqlRows.map((r) => [String(mysqlKey(r)), r]));
    for (const [id, m] of mongoMap) {
      const s = mysqlMap.get(id);
      if (!s) {
        errors.push(`${mongoName}[${id}] missing in mysql`);
        continue;
      }
      const mc = canonical(mongoMapFn(m));
      const sc = canonical(mysqlMapFn(s));
      if (mc !== sc) {
        errors.push(`${mongoName}[${id}] normalized document mismatch`);
      }
    }
    checks.push(mongoName);
  }

  const mongoAudit = await db.collection('audit_logs').find({}).sort({ at: 1 }).toArray();
  const [mysqlAudit] = await pool.query('SELECT * FROM sdk_audit_logs ORDER BY at, id');
  if (mongoAudit.length !== mysqlAudit.length) {
    errors.push(`audit_logs count mismatch: mongo=${mongoAudit.length} mysql=${mysqlAudit.length}`);
  }
  for (let i = 0; i < Math.max(mongoAudit.length, mysqlAudit.length); i++) {
    const m = mongoAudit[i];
    const s = mysqlAudit[i];
    if (!m || !s) {
      if (m || s) errors.push(`audit_logs row missing at index ${i}`);
      continue;
    }
    const mc = canonical({
      action: m.action,
      targetUid: m.targetUid !== undefined && m.targetUid !== null ? String(m.targetUid) : null,
      detail: m.detail !== undefined ? m.detail : null,
      ip: m.ip || null,
      at: toIso(m.at),
    });
    const sc = canonical({
      action: s.action,
      targetUid: s.target_uid || null,
      detail: s.detail ? parseMaybeJson(s.detail, null) : null,
      ip: s.ip || null,
      at: toIso(s.at),
    });
    if (mc !== sc) errors.push(`audit_logs[${i}] normalized mismatch`);
  }
  checks.push('audit_logs');

  return { errors, checks };
}

async function main() {
  const store = new MySQLStore(config.mysql || {});
  await store.init();
  const db = await connectMongo();
  try {
    if (VERIFY_ONLY) {
      const result = await verify(db, store.pool);
      console.log('verified collections:', result.checks.join(', '));
      if (result.errors.length) {
        console.error('VERIFY FAILED:');
        for (const error of result.errors) console.error(' -', error);
        process.exitCode = 1;
      } else {
        console.log('verify: ALL OK');
      }
      return;
    }
    if (DROP) {
      await truncateAll(store.pool);
      console.log('dropped existing sdk_* rows');
    }
    const counts = await migrate(db, store.pool);
    console.log('migrated counts:', JSON.stringify(counts));
    if (VERIFY) {
      const result = await verify(db, store.pool);
      console.log('verified collections:', result.checks.join(', '));
      if (result.errors.length) {
        console.error('VERIFY FAILED:');
        for (const error of result.errors) console.error(' -', error);
        process.exitCode = 1;
      } else {
        console.log('verify: ALL OK');
      }
    }
  } finally {
    await store.close().catch(() => {});
    await db.client.close().catch(() => {});
  }
}

main().catch((e) => {
  console.error('migration failed:', e);
  process.exit(1);
});
