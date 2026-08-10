'use strict';

const fs = require('fs');
const path = require('path');
const { hashToken, isHashed } = require('./token-utils');
const { MongoDBStore } = require('./store-mongo');

class FileStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.settingsPath = path.join(
      path.dirname(filePath),
      `${path.basename(filePath, path.extname(filePath))}-settings.json`
    );
    this.accounts = new Map();
    this.admins = new Map();
    this.adminPending = new Map();
    this.adminSessions = new Map();
    this.auditLogs = [];
    this.webSessions = new Map();
    this.passwordResets = new Map();
    this.settings = {};
    this.inviteCodes = new Map();
    this.emailVerifications = new Map();
    this.loginCodes = new Map();
  }

  async init() {
    if (fs.existsSync(this.filePath)) {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      for (const [id, account] of Object.entries(raw)) {
        this.accounts.set(String(id), account);
      }
    }
    if (fs.existsSync(this.settingsPath)) {
      try {
        this.settings = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8')) || {};
      } catch (e) {
        this.settings = {};
      }
    }
    await this.normalizeTokens();
  }

  async getSetting(key) {
    return this.settings[key];
  }

  async setSetting(key, value) {
    this.settings[key] = value;
    fs.mkdirSync(path.dirname(this.settingsPath), { recursive: true });
    const tmp = this.settingsPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.settings, null, 2));
    fs.renameSync(tmp, this.settingsPath);
  }

  async createInviteCode({ codeHash, maxUses = 1, expiresAt, createdBy = null, note = null }) {
    const doc = {
      codeHash: String(codeHash),
      maxUses,
      usedCount: 0,
      usedBy: [],
      status: 'unused',
      expiresAt,
      createdBy,
      note,
      createdAt: new Date().toISOString(),
    };
    this.inviteCodes.set(String(codeHash), doc);
    return doc;
  }

  async getInviteByCodeHash(codeHash) {
    return this.inviteCodes.get(String(codeHash)) || null;
  }

  async listInviteCodes() {
    return Array.from(this.inviteCodes.values()).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  async markInviteUsed(codeHash, uid) {
    const doc = this.inviteCodes.get(String(codeHash));
    if (!doc || doc.status !== 'unused' || doc.usedCount >= doc.maxUses) return false;
    doc.usedCount += 1;
    doc.usedBy.push(String(uid));
    if (doc.usedCount >= doc.maxUses) doc.status = 'used';
    return true;
  }

  async revokeInvite(codeHash) {
    const doc = this.inviteCodes.get(String(codeHash));
    if (doc) doc.status = 'disabled';
  }

  async upsertEmailVerification(email, { codeHash, expiresAt, purpose }) {
    this.emailVerifications.set(String(email).toLowerCase(), {
      codeHash: String(codeHash),
      expiresAt,
      purpose,
      attempts: 0,
      verified: false,
      createdAt: new Date().toISOString(),
    });
  }

  async getEmailVerification(email) {
    return this.emailVerifications.get(String(email).toLowerCase()) || null;
  }

  async updateEmailVerification(email, patch) {
    const doc = this.emailVerifications.get(String(email).toLowerCase());
    if (doc) Object.assign(doc, patch);
  }

  async deleteEmailVerification(email) {
    this.emailVerifications.delete(String(email).toLowerCase());
  }

  async upsertLoginCode(username, { codeHash, expiresAt, uid }) {
    this.loginCodes.set(String(username), {
      username: String(username),
      uid: String(uid),
      codeHash: String(codeHash),
      expiresAt,
      createdAt: new Date().toISOString(),
      usedAt: null,
    });
  }

  async getLoginCode(username) {
    return this.loginCodes.get(String(username)) || null;
  }

  async consumeLoginCode(username, code) {
    const key = String(username);
    const doc = this.loginCodes.get(key);
    if (!doc || doc.expiresAt <= Date.now() || doc.usedAt) {
      return { ok: false, reason: 'not_found' };
    }
    if (doc.codeHash !== hashToken(code)) {
      return { ok: false, reason: 'mismatch' };
    }
    this.loginCodes.delete(key);
    return { ok: true, uid: doc.uid };
  }

  async deleteLoginCode(username) {
    this.loginCodes.delete(String(username));
  }

  async normalizeTokens() {
    let changed = false;
    for (const account of this.accounts.values()) {
      if (account.sessionKey && !isHashed(account.sessionKey)) {
        account.sessionKey = hashToken(account.sessionKey);
        changed = true;
      }
      if (account.token && !isHashed(account.token)) {
        account.token = hashToken(account.token);
        changed = true;
      }
    }
    if (changed) await this.save();
  }

  async save() {
    const data = Object.fromEntries(this.accounts);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, this.filePath);
  }

  async getAccountByName(username) {
    for (const account of this.accounts.values()) {
      if (account.username === username) return account;
    }
    return null;
  }

  async getAccountById(id) {
    return this.accounts.get(String(id)) || null;
  }

  async getAccountByEmail(email) {
    if (!email) return null;
    for (const account of this.accounts.values()) {
      if (account.email === email) return account;
    }
    return null;
  }

  async listAccounts() {
    return Array.from(this.accounts.values());
  }

  async nextId() {
    let max = 0;
    for (const id of this.accounts.keys()) {
      const n = Number(id);
      if (Number.isFinite(n) && n > max) max = n;
    }
    return max + 1;
  }

  async createAccount({ username, passwordHash, email = '', reservedPlayerId = 0, id = null }) {
    const accountId = id !== null ? String(id) : String(await this.nextId());
    const account = {
      id: accountId,
      username,
      passwordHash,
      email,
      token: null,
      sessionKey: null,
      permissions: [],
      reservedPlayerId,
      failedLoginCount: 0,
      lockUntil: 0,
      lockLevel: 0,
      banUntil: 0,
      banReason: null,
      cheatCount: 0,
      boundDevices: [],
      sessionKeyExpiresAt: 0,
      createdAt: new Date().toISOString(),
    };
    this.accounts.set(accountId, account);
    await this.save();
    return account;
  }

  async updateAccount(account) {
    this.accounts.set(String(account.id), account);
    await this.save();
  }

  async removeAccount(id) {
    const uid = String(id);
    this.accounts.delete(uid);
    for (const [name, code] of this.loginCodes) {
      if (String(code.uid) === uid) this.loginCodes.delete(name);
    }
    for (const [token, session] of this.webSessions) {
      if (String(session.uid) === uid) this.webSessions.delete(token);
    }
    for (const [tokenHash, reset] of this.passwordResets) {
      if (String(reset.uid) === uid) this.passwordResets.delete(tokenHash);
    }
    await this.save();
  }

  async addAudit(entry) {
    this.auditLogs.unshift({ ...entry, at: entry.at || new Date().toISOString() });
  }

  async listAudit({ limit = 100, offset = 0 } = {}) {
    return this.auditLogs.slice(offset, offset + limit);
  }

  async createAdmin({ username, passwordHash, role = 'admin' }) {
    const admin = {
      _id: username,
      username,
      passwordHash,
      role,
      failedLoginCount: 0,
      lockUntil: 0,
      lockLevel: 0,
      createdAt: new Date().toISOString(),
    };
    this.admins.set(username, admin);
    return admin;
  }

  async getAdminByName(username) {
    return this.admins.get(username) || null;
  }

  async listAdmins() {
    return Array.from(this.admins.values()).sort((a, b) => (a.username < b.username ? -1 : 1));
  }

  async updateAdmin(admin) {
    this.admins.set(admin.username, admin);
  }

  async removeAdmin(username) {
    this.admins.delete(username);
  }

  async createAdminPending({ username, passwordHash, role = 'admin', code, expiresAt }) {
    this.adminPending.set(username, { username, passwordHash, role, code, expiresAt });
  }

  async getAdminPendingByCode(code) {
    for (const pending of this.adminPending.values()) {
      if (pending.code === code) return pending;
    }
    return null;
  }

  async removeAdminPending(username) {
    this.adminPending.delete(username);
  }

  async createAdminSession({ token, adminUsername, expiresAt }) {
    this.adminSessions.set(token, { token, adminUsername, expiresAt });
  }

  async getAdminSession(token) {
    const session = this.adminSessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.adminSessions.delete(token);
      return null;
    }
    return session;
  }

  async deleteAdminSession(token) {
    this.adminSessions.delete(token);
  }

  async createWebSession({ token, uid, expiresAt }) {
    this.webSessions.set(token, { token, uid: String(uid), expiresAt });
  }

  async getWebSession(token) {
    const session = this.webSessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.webSessions.delete(token);
      return null;
    }
    return session;
  }

  async deleteWebSession(token) {
    this.webSessions.delete(token);
  }

  async createPasswordReset({ tokenHash, uid, expiresAt }) {
    this.passwordResets.set(tokenHash, { tokenHash, uid: String(uid), expiresAt });
  }

  async getPasswordReset(tokenHash) {
    const reset = this.passwordResets.get(tokenHash);
    if (!reset) return null;
    if (reset.expiresAt <= Date.now()) {
      this.passwordResets.delete(tokenHash);
      return null;
    }
    return reset;
  }

  async deletePasswordReset(tokenHash) {
    this.passwordResets.delete(tokenHash);
  }
}

class MySQLStore {
  constructor(cfg) {
    this.cfg = cfg;
  }

  async init() {
    let mysql;
    try {
      mysql = require('mysql2/promise');
    } catch (e) {
      throw new Error('mysql2 is not installed; run `npm install mysql2` to use the MySQL store');
    }
    this.pool = mysql.createPool({
      host: this.cfg.host,
      port: this.cfg.port,
      user: this.cfg.user,
      password: this.cfg.password,
      database: this.cfg.database,
      waitForConnections: true,
      connectionLimit: 10,
    });
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS sdk_accounts (
        id BIGINT UNSIGNED PRIMARY KEY,
        username VARCHAR(64) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NULL,
        email VARCHAR(128) NULL,
        token VARCHAR(128) NULL,
        session_key VARCHAR(128) NULL,
        permissions TEXT NULL,
        reserved_player_id INT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_token (token),
        INDEX idx_session_key (session_key)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    await this.normalizeTokens();
  }

  async normalizeTokens() {
    const [rows] = await this.pool.query(
      'SELECT id, session_key, token FROM sdk_accounts WHERE session_key IS NOT NULL OR token IS NOT NULL'
    );
    for (const row of rows) {
      if (row.session_key && !isHashed(row.session_key)) {
        await this.pool.query('UPDATE sdk_accounts SET session_key = ? WHERE id = ?', [
          hashToken(row.session_key),
          row.id,
        ]);
      }
      if (row.token && !isHashed(row.token)) {
        await this.pool.query('UPDATE sdk_accounts SET token = ? WHERE id = ?', [
          hashToken(row.token),
          row.id,
        ]);
      }
    }
  }

  rowToAccount(row) {
    return row ? {
      id: String(row.id),
      username: row.username,
      passwordHash: row.password_hash,
      email: row.email || '',
      token: row.token,
      sessionKey: row.session_key,
      permissions: row.permissions ? JSON.parse(row.permissions) : [],
      reservedPlayerId: row.reserved_player_id || 0,
    } : null;
  }

  async getAccountByName(username) {
    const [rows] = await this.pool.query('SELECT * FROM sdk_accounts WHERE username = ?', [username]);
    return this.rowToAccount(rows[0]);
  }

  async getAccountById(id) {
    const [rows] = await this.pool.query('SELECT * FROM sdk_accounts WHERE id = ?', [Number(id)]);
    return this.rowToAccount(rows[0]);
  }

  async listAccounts() {
    const [rows] = await this.pool.query('SELECT * FROM sdk_accounts ORDER BY id');
    return rows.map((row) => this.rowToAccount(row));
  }

  async nextId() {
    const [rows] = await this.pool.query('SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM sdk_accounts');
    return Number(rows[0].next_id);
  }

  async createAccount({ username, passwordHash, email = '', reservedPlayerId = 0, id = null }) {
    const accountId = id !== null ? Number(id) : await this.nextId();
    await this.pool.query(
      'INSERT INTO sdk_accounts (id, username, password_hash, email, permissions, reserved_player_id) VALUES (?, ?, ?, ?, ?, ?)',
      [accountId, username, passwordHash, email, JSON.stringify([]), reservedPlayerId]
    );
    return this.getAccountById(accountId);
  }

  async updateAccount(account) {
    await this.pool.query(
      `UPDATE sdk_accounts
       SET password_hash = ?, email = ?, token = ?, session_key = ?, permissions = ?
       WHERE id = ?`,
      [
        account.passwordHash,
        account.email || '',
        account.token,
        account.sessionKey,
        JSON.stringify(account.permissions || []),
        Number(account.id),
      ]
    );
  }

  async removeAccount(id) {
    const uid = Number(id);
    await this.pool.query('DELETE FROM sdk_accounts WHERE id = ?', [uid]);
    try {
      await this.pool.query('DELETE FROM sdk_web_sessions WHERE uid = ?', [uid]);
      await this.pool.query('DELETE FROM sdk_password_resets WHERE uid = ?', [uid]);
    } catch (e) {
      // Web session/reset tables may not exist in the MySQL store skeleton yet.
    }
  }

  async getSetting(key) {
    try {
      const [rows] = await this.pool.query('SELECT value FROM sdk_settings WHERE `key` = ?', [String(key)]);
      if (!rows.length) return null;
      try {
        return JSON.parse(rows[0].value);
      } catch (e) {
        return rows[0].value;
      }
    } catch (e) {
      return null;
    }
  }

  async setSetting(key, value) {
    try {
      await this.pool.query(
        'INSERT INTO sdk_settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
        [String(key), JSON.stringify(value)]
      );
    } catch (e) {
      // settings table may not exist in the MySQL store skeleton yet
    }
  }

  async createInviteCode() {
    return null;
  }

  async getInviteByCodeHash() {
    return null;
  }

  async listInviteCodes() {
    return [];
  }

  async markInviteUsed() {
    return false;
  }

  async revokeInvite() {}

  async upsertEmailVerification() {}

  async getEmailVerification() {
    return null;
  }

  async updateEmailVerification() {}

  async deleteEmailVerification() {}
}

async function createStore(config) {
  const storeConfig = config.store || {};
  if (storeConfig.type === 'mongodb') {
    return new MongoDBStore(config.mongodb || {});
  }
  if (storeConfig.type === 'mysql') {
    return new MySQLStore(config.mysql);
  }
  const filePath = require('./config').resolve(storeConfig.path || './data/accounts.json');
  return new FileStore(filePath);
}

module.exports = { createStore, FileStore, MySQLStore };
