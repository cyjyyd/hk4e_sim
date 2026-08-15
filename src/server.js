'use strict';

const http = require('http');
const { config, resolve } = require('./config');
const { createStore } = require('./store');
const { loadKeys } = require('./crypto-utils');
const { createRouter } = require('./routes');
const { createGameDb } = require('./game-db');
const { createRedis } = require('./redis');
const { logger, setLevel } = require('./logger');
const { AntiCheatWatcher } = require('./anti-cheat-watcher');
const { queryOnlinePlayerCount } = require('./muip');

async function main() {
  setLevel((config.log && config.log.level) || process.env.SDK_LOG_LEVEL);
  const store = await createStore(config);
  await store.init();
  const gameDb = createGameDb(config, resolve('.'));
  await gameDb.init();
  let redis = null;
  if (config.redis && config.redis.enabled) {
    redis = await createRedis(config, resolve('.'));
  }
  const keys = loadKeys(resolve(config.keysPath || './keys'));
  const state = { onlineCount: 0 };
  const handler = createRouter({ config, store, keys, state, gameDb, redis });
  const server = http.createServer(handler);
  const httpCfg = config.http || {};
  server.maxConnections = httpCfg.maxConnections || 200;
  server.requestTimeout = httpCfg.requestTimeoutMs || 15000;
  server.headersTimeout = httpCfg.headersTimeoutMs || 8000;
  server.keepAliveTimeout = httpCfg.keepAliveTimeoutMs || 5000;
  server.on('clientError', (err, socket) => {
    logger.debug(`[sdk] client socket error: ${err.message}`);
    if (socket && !socket.destroyed && socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else if (socket && !socket.destroyed) socket.destroy();
  });
  server.on('error', (e) => {
    logger.error(`[sdk] http server error: ${e.message}`);
    process.exit(1);
  });

  server.listen(config.server.bindPort, config.server.bindAddress, () => {
    logger.info(`[sdk] listening on http://${config.server.bindAddress}:${config.server.bindPort}`);
    logger.info(`[sdk] game version ${config.gameVersion}, store=${config.store.type}, regions=${config.dispatch.regions.length}`);
    logger.info(`[sdk] redis rate-limit ${redis ? 'enabled (db ' + config.redis.db + ')' : 'disabled (memory fallback)'}`);
  });
  const antiCheatWatcher = new AntiCheatWatcher({
    config,
    store,
    root: resolve('.'),
    gameDb,
    log: console,
  });
  antiCheatWatcher.start();
  async function syncOnlineCount() {
    try {
      const count = await queryOnlinePlayerCount(config);
      if (state.onlineCount !== count) {
        state.onlineCount = count;
        logger.debug(`[muip] online count updated: ${count}`);
      }
    } catch (e) {
      logger.error('[muip] online count sync failed:', e.message);
    }
  }
  syncOnlineCount();
  const onlineCountTimer = setInterval(
    syncOnlineCount,
    (config.muip && config.muip.pollIntervalMs) || 10000
  );

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('[sdk] shutting down');
    if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    const finishCleanup = async () => {
      clearInterval(onlineCountTimer);
      antiCheatWatcher.stop();
      try {
        await gameDb.close();
      } catch (e) {
        logger.error('[sdk] gameDb close failed:', e.message);
      }
      try {
        await store.close();
      } catch (e) {
        logger.error('[sdk] store close failed:', e.message);
      }
      if (redis) {
        try {
          await redis.quit();
        } catch (e) {
          logger.error('[sdk] redis quit failed:', e.message);
        }
      }
    };
    server.close(() => {
      finishCleanup()
        .catch((e) => {
          logger.error('[sdk] shutdown cleanup failed:', (e && e.stack) || e);
        })
        .finally(() => process.exit(0));
    });
    setTimeout(() => {
      logger.warn('[sdk] forced shutdown after timeout');
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      process.exit(1);
    }, 3000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  logger.error('[sdk] failed to start:', e);
  process.exit(1);
});
