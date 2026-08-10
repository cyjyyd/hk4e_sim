'use strict';

/**
 * SDK prototype automatic backup.
 * Usage: node tools/backup.js [label] [keep]
 *   label - backup directory name under backups/auto (default: ISO timestamp)
 *   keep  - number of old backups to keep (default: 30)
 *
 * Dumps store data (MongoDB collections / MySQL tables / file or SQLite file),
 * the game-side t_player_uid mapping table, and a copy of config.json.
 */

const fs = require('fs');
const path = require('path');
const { config, resolve } = require('../src/config');
const { createStore } = require('../src/store');
const { createGameDb } = require('../src/game-db');

async function main() {
  const label = process.argv[2] || new Date().toISOString().replace(/[:.]/g, '-');
  const keep = Number(process.argv[3]) || 30;
  const baseDir = path.join(resolve('.'), 'backups', 'auto');
  const backupDir = path.join(baseDir, label);
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });

  const manifest = {
    createdAt: new Date().toISOString(),
    label,
    storeType: config.store.type || 'file',
    collections: {},
  };

  const store = await createStore(config);
  await store.init();

  if (config.store.type === 'mongodb') {
    const db = store.client.db(config.mongodb.database || 'hk4e_sdk_gio');
    const names = [
      'accounts',
      'admins',
      'admin_pending',
      'admin_sessions',
      'web_sessions',
      'password_resets',
      'audit_logs',
      'settings',
    ];
    for (const name of names) {
      let docs = [];
      try {
        docs = await db.collection(name).find({}).toArray();
      } catch (e) {
        docs = null;
      }
      if (docs) {
        fs.writeFileSync(path.join(backupDir, `${name}.json`), JSON.stringify(docs, null, 2));
        manifest.collections[name] = docs.length;
      } else {
        manifest.collections[name] = 'unavailable';
      }
    }
  } else if (config.store.type === 'file') {
    const dbFile = store.filePath || resolve(config.store.path || './data/accounts.db');
    if (fs.existsSync(dbFile)) {
      const dest = path.join(backupDir, 'accounts.db');
      if (store.db && typeof store.db.backup === 'function') {
        await store.db.backup(dest);
      } else {
        fs.copyFileSync(dbFile, dest);
      }
      manifest.collections.accounts = 'sqlite';
    }
  } else if (config.store.type === 'mysql') {
    const tables = [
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
    for (const name of tables) {
      try {
        const [rows] = await store.pool.query(`SELECT * FROM \`${name}\``);
        fs.writeFileSync(path.join(backupDir, `${name}.json`), JSON.stringify(rows, null, 2));
        manifest.collections[name] = rows.length;
      } catch (e) {
        manifest.collections[name] = 'unavailable';
      }
    }
  }

  const gameDb = createGameDb(config, resolve('.'));
  await gameDb.init();
  try {
    const [rows] = await gameDb.pool.query('SELECT * FROM t_player_uid');
    fs.writeFileSync(path.join(backupDir, 't_player_uid.json'), JSON.stringify(rows, null, 2));
    manifest.collections.t_player_uid = rows.length;
  } catch (e) {
    manifest.collections.t_player_uid = 'error: ' + e.message;
  }

  const configSrc = path.join(resolve('.'), 'config.json');
  if (fs.existsSync(configSrc)) {
    fs.copyFileSync(configSrc, path.join(backupDir, 'config.json'));
  }
  fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  for (const file of fs.readdirSync(backupDir)) {
    fs.chmodSync(path.join(backupDir, file), 0o600);
  }

  // Prune old backups, keeping the newest `keep` directories.
  const oldDirs = fs
    .readdirSync(baseDir)
    .filter((d) => d !== label)
    .map((d) => path.join(baseDir, d))
    .filter((d) => fs.statSync(d).isDirectory())
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  const toRemove = oldDirs.slice(keep);
  for (const dir of toRemove) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  manifest.pruned = toRemove.map((d) => path.basename(d));

  await gameDb.close().catch(() => {});
  await store.close().catch(() => {});
  console.log(JSON.stringify(manifest));
}

main().catch((e) => {
  console.error('[backup] failed:', e);
  process.exit(1);
});
