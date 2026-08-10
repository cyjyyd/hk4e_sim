'use strict';

const fs = require('fs');
const path = require('path');

function parseMysqlConf(xmlPath) {
  const text = fs.readFileSync(xmlPath, 'utf8');
  const m = /<Db [^>]*host="([^"]+)"[^>]*port="([^"]+)"[^>]*user="([^"]+)"[^>]*pwd="([^"]+)"/.exec(
    text
  );
  if (!m) throw new Error(`cannot parse MySQL config from ${xmlPath}`);
  return {
    host: m[1],
    port: Number(m[2]),
    user: m[3],
    password: m[4],
  };
}

class GameDb {
  constructor({ host, port, user, password, database = 'db_hk4e_user_gio' }) {
    this.database = database;
    this.credentials = { host, port, user, password };
    this.pool = null;
  }

  async init() {
    const mysql = require('mysql2/promise');
    this.pool = mysql.createPool({
      ...this.credentials,
      database: this.database,
      waitForConnections: true,
      connectionLimit: 5,
    });
  }

  async isUidTaken(uid) {
    const [rows] = await this.pool.query(
      'SELECT 1 FROM t_player_uid WHERE uid = ? OR (account_type = 1 AND account_uid = ?) LIMIT 1',
      [uid, String(uid)]
    );
    return rows.length > 0;
  }

  async reservePlayerUid(uid) {
    await this.pool.query(
      'INSERT INTO t_player_uid (uid, account_type, account_uid, ext) VALUES (?, 1, ?, ?)',
      [uid, String(uid), '{"reg_platform":3}\n']
    );
  }

  async deleteReservation(uid) {
    await this.pool.query(
      'DELETE FROM t_player_uid WHERE uid = ? AND account_type = 1 AND account_uid = ?',
      [uid, String(uid)]
    );
  }

  async syncBan({ uid, reason, untilMs }) {
    const uidNum = Number(uid);
    const fmt = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
    await this.pool.query(
      'DELETE FROM db_hk4e_config_gio.t_login_black_uid_config WHERE uid = ?',
      [uidNum]
    );
    await this.pool.query(
      'INSERT INTO db_hk4e_config_gio.t_login_black_uid_config (uid, begin_time, end_time, msg) VALUES (?, ?, ?, ?)',
      [uidNum, fmt(Date.now()), fmt(untilMs), reason || '']
    );
  }

  async syncUnban(uid) {
    await this.pool.query(
      'DELETE FROM db_hk4e_config_gio.t_login_black_uid_config WHERE uid = ?',
      [Number(uid)]
    );
  }

  async close() {
    if (this.pool) await this.pool.end();
  }
}

function createGameDb(config, root) {
  const gdb = config.gameDatabase || {};
  let credentials;
  const envHost = process.env.SDK_GAME_DB_HOST;
  const envUser = process.env.SDK_GAME_DB_USER;
  if (envHost && envUser) {
    credentials = {
      host: envHost,
      port: process.env.SDK_GAME_DB_PORT ? Number(process.env.SDK_GAME_DB_PORT) : 3306,
      user: envUser,
      password: process.env.SDK_GAME_DB_PASSWORD || '',
    };
  } else if (gdb.host && gdb.user) {
    credentials = {
      host: gdb.host,
      port: gdb.port || 3306,
      user: gdb.user,
      password: process.env.SDK_GAME_DB_PASSWORD || gdb.password || '',
    };
  } else {
    const confPath = path.resolve(root, gdb.confPath || '../dispatch/conf/dispatch.xml');
    credentials = parseMysqlConf(confPath);
    if (process.env.SDK_GAME_DB_PASSWORD) credentials.password = process.env.SDK_GAME_DB_PASSWORD;
  }
  return new GameDb({
    ...credentials,
    database: gdb.database || 'db_hk4e_user_gio',
  });
}

module.exports = { createGameDb, GameDb };
