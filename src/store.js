'use strict';

const { MongoDBStore } = require('./store-mongo');
const { MySQLStore } = require('./store-mysql');
const { SQLiteStore } = require('./store-sqlite');

async function createStore(config) {
  const storeConfig = config.store || {};
  if (storeConfig.type === 'mongodb') {
    return new MongoDBStore(config.mongodb || {});
  }
  if (storeConfig.type === 'mysql') {
    return new MySQLStore(config.mysql || {});
  }
  const filePath = require('./config').resolve(storeConfig.path || './data/accounts.db');
  return new SQLiteStore(filePath);
}

module.exports = { createStore, FileStore: SQLiteStore, SQLiteStore, MySQLStore };
