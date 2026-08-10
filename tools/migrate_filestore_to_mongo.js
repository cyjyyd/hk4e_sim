#!/usr/bin/env node
'use strict';

/**
 * Migrate FileStore accounts (data/accounts.json) to MongoDB.
 *
 * Usage:
 *   node tools/migrate_filestore_to_mongo.js [--drop]
 */

const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');
const { config, resolve } = require('../src/config');

async function main() {
  const drop = process.argv.includes('--drop');
  const filePath = resolve(config.store.path || './data/accounts.json');
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const mongoCfg = config.mongodb || {};
  const client = new MongoClient(mongoCfg.connectionUri || 'mongodb://localhost:27017', {
    serverSelectionTimeoutMS: 5000,
  });
  await client.connect();
  const db = client.db(mongoCfg.database || 'hk4e_sdk_gio');
  const accounts = db.collection(mongoCfg.collection || 'accounts');
  if (drop) await accounts.deleteMany({});
  await accounts.createIndex({ username: 1 }, { unique: true });

  let inserted = 0;
  for (const [id, account] of Object.entries(data)) {
    const doc = {
      _id: String(id),
      username: account.username,
      passwordHash: account.passwordHash || null,
      email: account.email || '',
      token: account.token || null,
      sessionKey: account.sessionKey || null,
      permissions: Array.isArray(account.permissions) ? account.permissions : [],
      reservedPlayerId: account.reservedPlayerId || 0,
      createdAt: account.createdAt || new Date().toISOString(),
    };
    await accounts.updateOne({ _id: doc._id }, { $set: doc }, { upsert: true });
    inserted += 1;
  }
  console.log(
    `migrated ${inserted} accounts -> ${mongoCfg.database || 'hk4e_sdk_gio'}.${mongoCfg.collection || 'accounts'}`
  );
  await client.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
