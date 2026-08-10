'use strict';

const fs = require('fs');
const path = require('path');

function parseRedisConf(xmlPath) {
  const text = fs.readFileSync(xmlPath, 'utf8');
  const m = /<Db [^>]*host="([^"]+)"[^>]*port="([^"]+)"[^>]*pwd="([^"]+)"/.exec(text);
  if (!m) throw new Error(`cannot parse Redis config from ${xmlPath}`);
  return { host: m[1], port: Number(m[2]), password: m[3] };
}

async function createRedis(config, root) {
  const rc = config.redis || {};
  let password = process.env.SDK_REDIS_PASSWORD || rc.password || '';
  if (!password) {
    try {
      password = parseRedisConf(path.resolve(root, '../dispatch/conf/dispatch.xml')).password;
    } catch (e) {
      password = '';
    }
  }
  const Redis = require('ioredis');
  const client = new Redis({
    host: rc.host || '127.0.0.1',
    port: rc.port || 6379,
    password: password || undefined,
    db: rc.db !== undefined ? rc.db : 15,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 3000,
  });
  await client.connect();
  return client;
}

module.exports = { createRedis };
