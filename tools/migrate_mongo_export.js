#!/usr/bin/env node
'use strict';

/**
 * Migrate old Grasscutter MongoDB account export to prototype storage.
 *
 * On the old SDK server, export accounts first:
 *   mongoexport -d grasscutter -c accounts --jsonArray -o accounts.json
 *
 * Then run:
 *   node tools/migrate_mongo_export.js --in accounts.json --out accounts-export.json
 * or:
 *   node tools/migrate_mongo_export.js --in accounts.json --format sql --out accounts.sql
 *
 * Notes:
 * - Old Grasscutter did not validate passwords (EXPERIMENTAL_RealPassword=false),
 *   so `password` has no meaningful hash. We always set password_hash = NULL and
 *   require each account to set a password via admin CLI or the web flow.
 * - Old token/sessionKey are dropped on purpose: clients must log in again.
 * - UID (`_id`) is preserved because the C++ game server identifies players by it.
 */

const fs = require('fs');
const path = require('path');
const { resolve } = require('../src/config');

function parseArgs(argv) {
  const args = { format: 'file' };
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i];
    const val = argv[i + 1];
    if (key === '--in') args.in = val;
    else if (key === '--out') args.out = val;
    else if (key === '--format') args.format = val;
  }
  return args;
}

function docId(doc) {
  const id = doc._id;
  if (id && typeof id === 'object' && id.$oid) return String(id.$oid);
  return String(id);
}

function normalizeAccount(doc) {
  return {
    id: docId(doc),
    username: doc.username || '',
    passwordHash: null, // Old passwords are meaningless; force password setup.
    email: doc.email || '',
    token: null,
    sessionKey: null,
    permissions: Array.isArray(doc.permissions) ? doc.permissions : [],
    reservedPlayerId: doc.reservedPlayerId || 0,
    locale: doc.locale || '',
    banReason: doc.banReason || null,
    banStartTime: doc.banStartTime || 0,
    banEndTime: doc.banEndTime || 0,
    isBanned: !!doc.isBanned,
    createdAt: new Date().toISOString(),
  };
}

function sqlEscape(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return String(value);
  return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "''") + "'";
}

function toJsonAccounts(accounts) {
  const out = {};
  for (const account of accounts) out[account.id] = account;
  return JSON.stringify(out, null, 2);
}

function toSql(accounts) {
  const lines = [
    'CREATE TABLE IF NOT EXISTS sdk_accounts (',
    '  id BIGINT UNSIGNED PRIMARY KEY,',
    '  username VARCHAR(64) NOT NULL UNIQUE,',
    '  password_hash VARCHAR(255) NULL,',
    '  email VARCHAR(128) NULL,',
    '  token VARCHAR(128) NULL,',
    '  session_key VARCHAR(128) NULL,',
    '  permissions TEXT NULL,',
    '  reserved_player_id INT NULL,',
    '  locale VARCHAR(16) NULL,',
    '  failed_login_count INT NOT NULL DEFAULT 0,',
    '  lock_level INT NOT NULL DEFAULT 0,',
    '  lock_until BIGINT NOT NULL DEFAULT 0,',
    '  ban_until BIGINT NOT NULL DEFAULT 0,',
    '  ban_reason VARCHAR(255) NULL,',
    '  ban_start_time BIGINT NULL,',
    '  ban_end_time BIGINT NULL,',
    '  is_banned TINYINT(1) NOT NULL DEFAULT 0,',
    '  cheat_count INT NOT NULL DEFAULT 0,',
    '  bound_devices JSON NULL,',
    '  session_key_expires_at BIGINT NOT NULL DEFAULT 0,',
    '  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,',
    '  INDEX idx_token (token),',
    '  INDEX idx_session_key (session_key)',
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;',
    '',
  ];
  for (const a of accounts) {
    lines.push(
      `INSERT INTO sdk_accounts (id, username, password_hash, email, token, session_key, permissions, reserved_player_id, locale, ban_reason, ban_start_time, ban_end_time, is_banned, failed_login_count, lock_level, lock_until, ban_until, cheat_count, bound_devices, session_key_expires_at, created_at) VALUES (` +
        [
          Number(a.id),
          sqlEscape(a.username),
          sqlEscape(a.passwordHash),
          sqlEscape(a.email),
          sqlEscape(a.token),
          sqlEscape(a.sessionKey),
          sqlEscape(JSON.stringify(a.permissions)),
          Number(a.reservedPlayerId) || 0,
          sqlEscape(a.locale),
          sqlEscape(a.banReason),
          Number(a.banStartTime) || 0,
          Number(a.banEndTime) || 0,
          a.isBanned ? 1 : 0,
          0,
          0,
          0,
          Number(a.banEndTime) || 0,
          0,
          sqlEscape(JSON.stringify([])),
          0,
          sqlEscape(a.createdAt),
        ].join(', ') +
        `);`
    );
  }
  return lines.join('\n') + '\n';
}

function main() {
  const args = parseArgs(process.argv);
  if (!args.in || !args.out) {
    console.error('usage: node tools/migrate_mongo_export.js --in accounts.json --out <target> [--format file|sql]');
    process.exit(1);
  }
  const docs = JSON.parse(fs.readFileSync(resolve(args.in), 'utf8'));
  if (!Array.isArray(docs)) {
    console.error('input must be a JSON array (use mongoexport --jsonArray)');
    process.exit(1);
  }
  const accounts = docs.map(normalizeAccount);
  const content = args.format === 'sql' ? toSql(accounts) : toJsonAccounts(accounts);
  const outPath = resolve(args.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, content);
  console.log(
    `migrated ${accounts.length} accounts -> ${outPath} (format=${args.format}); ` +
    `all password_hash=NULL, token/sessionKey cleared`
  );
}

main();
