'use strict';

const { hashToken, isHashed, safeEqual, PREFIX } = require('./token-utils');

function toMysqlDate(value) {
  const d = value instanceof Date ? value : new Date(value || Date.now());
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 19).replace('T', ' ');
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch (e) {
    return fallback;
  }
}

class MySQLStore {
  constructor(cfg) {
    this.cfg = cfg || {};
    this.pool = null;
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
      charset: 'utf8mb4',
      timezone: 'Z',
    });
    await this.ensureSchema();
    await this.normalizeTokens();
    await this.normalizeSessions();
  }

  async close() {
    if (this.pool) await this.pool.end();
  }

  async ensureSchema() {
    const statements = [
      `CREATE TABLE IF NOT EXISTS sdk_accounts (
        id BIGINT UNSIGNED PRIMARY KEY,
        username VARCHAR(64) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NULL,
        email VARCHAR(128) NULL,
        token VARCHAR(128) NULL,
        session_key VARCHAR(128) NULL,
        permissions TEXT NULL,
        reserved_player_id INT NULL,
        locale VARCHAR(16) NULL,
        failed_login_count INT NOT NULL DEFAULT 0,
        lock_level INT NOT NULL DEFAULT 0,
        lock_until BIGINT NOT NULL DEFAULT 0,
        ban_until BIGINT NOT NULL DEFAULT 0,
        ban_reason VARCHAR(255) NULL,
        ban_start_time BIGINT NOT NULL DEFAULT 0,
        ban_end_time BIGINT NOT NULL DEFAULT 0,
        is_banned TINYINT(1) NOT NULL DEFAULT 0,
        cheat_count INT NOT NULL DEFAULT 0,
        bound_devices JSON NULL,
        session_key_expires_at BIGINT NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_token (token),
        INDEX idx_session_key (session_key),
        INDEX idx_email (email)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS sdk_settings (
        \`key\` VARCHAR(128) PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS sdk_invite_codes (
        code_hash VARCHAR(128) PRIMARY KEY,
        max_uses INT NOT NULL DEFAULT 1,
        used_count INT NOT NULL DEFAULT 0,
        used_by JSON NULL,
        status VARCHAR(16) NOT NULL DEFAULT 'unused',
        expires_at BIGINT NOT NULL,
        created_by VARCHAR(64) NULL,
        note TEXT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS sdk_email_verifications (
        email VARCHAR(128) PRIMARY KEY,
        code_hash VARCHAR(128) NOT NULL,
        expires_at BIGINT NOT NULL,
        purpose VARCHAR(64) NOT NULL,
        attempts INT NOT NULL DEFAULT 0,
        verified TINYINT(1) NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS sdk_login_codes (
        username VARCHAR(64) PRIMARY KEY,
        uid VARCHAR(32) NOT NULL,
        code_hash VARCHAR(128) NOT NULL,
        expires_at BIGINT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        used_at DATETIME NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS sdk_admins (
        username VARCHAR(64) PRIMARY KEY,
        password_hash VARCHAR(255) NOT NULL,
        role VARCHAR(16) NOT NULL DEFAULT 'admin',
        failed_login_count INT NOT NULL DEFAULT 0,
        lock_level INT NOT NULL DEFAULT 0,
        lock_until BIGINT NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS sdk_admin_pending (
        username VARCHAR(64) PRIMARY KEY,
        password_hash VARCHAR(255) NOT NULL,
        role VARCHAR(16) NOT NULL DEFAULT 'admin',
        code VARCHAR(255) NOT NULL,
        expires_at BIGINT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS sdk_admin_sessions (
        token VARCHAR(128) PRIMARY KEY,
        admin_username VARCHAR(64) NOT NULL,
        expires_at BIGINT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS sdk_web_sessions (
        token VARCHAR(128) PRIMARY KEY,
        uid VARCHAR(32) NOT NULL,
        expires_at BIGINT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_uid (uid)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS sdk_password_resets (
        token_hash VARCHAR(128) PRIMARY KEY,
        uid VARCHAR(32) NOT NULL,
        expires_at BIGINT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_uid (uid)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS sdk_audit_logs (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        action VARCHAR(64) NOT NULL,
        target_uid VARCHAR(32) NULL,
        detail JSON NULL,
        ip VARCHAR(64) NULL,
        at DATETIME NOT NULL,
        INDEX idx_at (at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ];
    for (const sql of statements) await this.pool.query(sql);
    await this.migrateAccountColumns();
    await this.migrateHashColumns();
  }

  async migrateAccountColumns() {
    const [cols] = await this.pool.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sdk_accounts'`
    );
    const existing = new Set(cols.map((c) => c.COLUMN_NAME));
    const additions = {
      locale: 'VARCHAR(16) NULL',
      failed_login_count: 'INT NOT NULL DEFAULT 0',
      lock_level: 'INT NOT NULL DEFAULT 0',
      lock_until: 'BIGINT NOT NULL DEFAULT 0',
      ban_until: 'BIGINT NOT NULL DEFAULT 0',
      ban_reason: 'VARCHAR(255) NULL',
      ban_start_time: 'BIGINT NOT NULL DEFAULT 0',
      ban_end_time: 'BIGINT NOT NULL DEFAULT 0',
      is_banned: 'TINYINT(1) NOT NULL DEFAULT 0',
      cheat_count: 'INT NOT NULL DEFAULT 0',
      bound_devices: 'JSON NULL',
      session_key_expires_at: 'BIGINT NOT NULL DEFAULT 0',
    };
    for (const [name, definition] of Object.entries(additions)) {
      if (!existing.has(name)) {
        await this.pool.query(`ALTER TABLE sdk_accounts ADD COLUMN \`${name}\` ${definition}`);
      }
    }
  }

  async migrateHashColumns() {
    const alters = [
      'ALTER TABLE sdk_invite_codes MODIFY COLUMN code_hash VARCHAR(128) NOT NULL',
      'ALTER TABLE sdk_email_verifications MODIFY COLUMN code_hash VARCHAR(128) NOT NULL',
      'ALTER TABLE sdk_login_codes MODIFY COLUMN code_hash VARCHAR(128) NOT NULL',
      'ALTER TABLE sdk_password_resets MODIFY COLUMN token_hash VARCHAR(128) NOT NULL',
      'ALTER TABLE sdk_admin_pending MODIFY COLUMN code VARCHAR(255) NOT NULL',
    ];
    for (const sql of alters) {
      try {
        await this.pool.query(sql);
      } catch (e) {
        // Table may be absent on very old schema; keep going.
      }
    }
  }

  rowToAccount(row) {
    if (!row) return null;
    return {
      id: String(row.id),
      username: row.username,
      passwordHash: row.password_hash,
      email: row.email || '',
      token: row.token || null,
      sessionKey: row.session_key || null,
      permissions: parseJson(row.permissions, []),
      reservedPlayerId: row.reserved_player_id || 0,
      locale: row.locale || '',
      failedLoginCount: row.failed_login_count || 0,
      lockUntil: row.lock_until || 0,
      lockLevel: row.lock_level || 0,
      banUntil: row.ban_until || 0,
      banReason: row.ban_reason || null,
      banStartTime: row.ban_start_time || 0,
      banEndTime: row.ban_end_time || 0,
      isBanned: !!row.is_banned,
      cheatCount: row.cheat_count || 0,
      boundDevices: parseJson(row.bound_devices, []),
      sessionKeyExpiresAt: row.session_key_expires_at || 0,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    };
  }

  docToAccount(row) {
    return this.rowToAccount(row);
  }

  async getAccountByName(username) {
    const [rows] = await this.pool.query('SELECT * FROM sdk_accounts WHERE username = ?', [username]);
    return this.rowToAccount(rows[0]);
  }

  async getAccountById(id) {
    const [rows] = await this.pool.query('SELECT * FROM sdk_accounts WHERE id = ?', [Number(id)]);
    return this.rowToAccount(rows[0]);
  }

  async getAccountByEmail(email) {
    if (!email) return null;
    const [rows] = await this.pool.query('SELECT * FROM sdk_accounts WHERE email = ? LIMIT 1', [email]);
    return this.rowToAccount(rows[0]);
  }

  async listAccounts() {
    const [rows] = await this.pool.query('SELECT * FROM sdk_accounts ORDER BY id');
    return rows.map((row) => this.rowToAccount(row));
  }

  async searchAccounts(query, limit = 500) {
    const cap = Math.min(1000, Math.max(1, Number(limit) || 500));
    const q = String(query || '').trim().toLowerCase();
    if (!q) {
      const [rows] = await this.pool.query('SELECT * FROM sdk_accounts ORDER BY id LIMIT ?', [cap]);
      return rows.map((row) => this.rowToAccount(row));
    }
    const like = `%${q.replace(/[%_]/g, '')}%`;
    const [rows] = await this.pool.query(
      'SELECT * FROM sdk_accounts WHERE CAST(id AS CHAR) LIKE ? OR LOWER(username) LIKE ? ORDER BY id LIMIT ?',
      [like, like, cap]
    );
    return rows.map((row) => this.rowToAccount(row));
  }

  async nextId() {
    const [rows] = await this.pool.query('SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM sdk_accounts');
    return Number(rows[0].next_id);
  }

  async createAccount({ username, passwordHash, email = '', reservedPlayerId = 0, id = null }) {
    const accountId = id !== null ? Number(id) : await this.nextId();
    const createdAt = toMysqlDate(new Date());
    await this.pool.query(
      `INSERT INTO sdk_accounts
        (id, username, password_hash, email, permissions, reserved_player_id, locale,
         failed_login_count, lock_level, lock_until, ban_until, ban_reason,
         ban_start_time, ban_end_time, is_banned, cheat_count, bound_devices,
         session_key_expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, NULL, 0, 0, 0, 0, ?, 0, ?)`,
      [
        accountId,
        username,
        passwordHash,
        email,
        JSON.stringify([]),
        reservedPlayerId,
        '',
        JSON.stringify([]),
        createdAt,
      ]
    );
    return this.getAccountById(accountId);
  }

  async updateAccount(account) {
    const isBanned = account.isBanned || (account.banUntil && account.banUntil > Date.now()) ? 1 : 0;
    await this.pool.query(
      `UPDATE sdk_accounts SET
         password_hash = ?, email = ?, token = ?, session_key = ?, permissions = ?,
         reserved_player_id = ?, locale = ?, failed_login_count = ?, lock_level = ?,
         lock_until = ?, ban_until = ?, ban_reason = ?, ban_start_time = ?,
         ban_end_time = ?, is_banned = ?, cheat_count = ?, bound_devices = ?,
         session_key_expires_at = ?
       WHERE id = ?`,
      [
        account.passwordHash,
        account.email || '',
        account.token || null,
        account.sessionKey || null,
        JSON.stringify(account.permissions || []),
        account.reservedPlayerId || 0,
        account.locale || '',
        account.failedLoginCount || 0,
        account.lockLevel || 0,
        account.lockUntil || 0,
        account.banUntil || 0,
        account.banReason || null,
        account.banStartTime || 0,
        account.banEndTime || account.banUntil || 0,
        isBanned,
        account.cheatCount || 0,
        JSON.stringify(account.boundDevices || []),
        account.sessionKeyExpiresAt || 0,
        Number(account.id),
      ]
    );
  }

  async removeAccount(id) {
    const uid = String(id);
    await this.pool.query('DELETE FROM sdk_accounts WHERE id = ?', [Number(id)]);
    await this.pool.query('DELETE FROM sdk_web_sessions WHERE uid = ?', [uid]);
    await this.pool.query('DELETE FROM sdk_password_resets WHERE uid = ?', [uid]);
    await this.pool.query('DELETE FROM sdk_login_codes WHERE uid = ?', [uid]);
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

  async normalizeSessions() {
    for (const table of ['sdk_admin_sessions', 'sdk_web_sessions']) {
      const [rows] = await this.pool.query(
        `SELECT token FROM \`${table}\` WHERE token IS NOT NULL AND token NOT LIKE ?`,
        [`${PREFIX}%`]
      );
      for (const row of rows) {
        await this.pool.query(`UPDATE \`${table}\` SET token = ? WHERE token = ?`, [
          hashToken(row.token),
          row.token,
        ]);
      }
    }
  }

  async getSetting(key) {
    const [rows] = await this.pool.query('SELECT value FROM sdk_settings WHERE `key` = ?', [String(key)]);
    if (!rows.length) return null;
    return parseJson(rows[0].value, rows[0].value);
  }

  async setSetting(key, value) {
    await this.pool.query(
      'INSERT INTO sdk_settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
      [String(key), JSON.stringify(value)]
    );
  }

  inviteRowToDoc(row) {
    return row ? {
      codeHash: row.code_hash,
      maxUses: row.max_uses,
      usedCount: row.used_count,
      usedBy: parseJson(row.used_by, []),
      status: row.status,
      expiresAt: row.expires_at,
      createdBy: row.created_by,
      note: row.note,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    } : null;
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
    await this.pool.query(
      `INSERT INTO sdk_invite_codes
        (code_hash, max_uses, used_count, used_by, status, expires_at, created_by, note, created_at)
       VALUES (?, ?, 0, ?, 'unused', ?, ?, ?, ?)`,
      [
        doc.codeHash,
        doc.maxUses,
        JSON.stringify([]),
        doc.expiresAt,
        doc.createdBy,
        doc.note,
        toMysqlDate(doc.createdAt),
      ]
    );
    return doc;
  }

  async getInviteByCodeHash(codeHash) {
    const [rows] = await this.pool.query('SELECT * FROM sdk_invite_codes WHERE code_hash = ?', [String(codeHash)]);
    return this.inviteRowToDoc(rows[0]);
  }

  async listInviteCodes() {
    const [rows] = await this.pool.query('SELECT * FROM sdk_invite_codes ORDER BY created_at DESC');
    return rows.map((row) => this.inviteRowToDoc(row));
  }

  async countInvitesCreatedBySince(username, sinceMs) {
    const [rows] = await this.pool.query(
      'SELECT COUNT(*) AS n FROM sdk_invite_codes WHERE created_by = ? AND created_at >= ?',
      [String(username || ''), toMysqlDate(sinceMs)]
    );
    return Number(rows[0] && rows[0].n) || 0;
  }

  async markInviteUsed(codeHash, uid) {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query('SELECT * FROM sdk_invite_codes WHERE code_hash = ? FOR UPDATE', [String(codeHash)]);
      const doc = rows[0];
      if (
        !doc ||
        doc.status !== 'unused' ||
        doc.used_count >= doc.max_uses ||
        Number(doc.expires_at) <= Date.now()
      ) {
        await conn.rollback();
        return false;
      }
      const usedBy = parseJson(doc.used_by, []);
      usedBy.push(String(uid));
      const usedCount = doc.used_count + 1;
      const status = usedCount >= doc.max_uses ? 'used' : 'unused';
      await conn.query(
        'UPDATE sdk_invite_codes SET used_count = ?, used_by = ?, status = ? WHERE code_hash = ?',
        [usedCount, JSON.stringify(usedBy), status, String(codeHash)]
      );
      await conn.commit();
      return true;
    } catch (e) {
      await conn.rollback().catch(() => {});
      throw e;
    } finally {
      conn.release();
    }
  }

  async revokeInvite(codeHash) {
    await this.pool.query('UPDATE sdk_invite_codes SET status = ? WHERE code_hash = ?', ['disabled', String(codeHash)]);
  }

  emailVerificationRowToDoc(row) {
    return row ? {
      email: row.email,
      codeHash: row.code_hash,
      expiresAt: row.expires_at,
      purpose: row.purpose,
      attempts: row.attempts,
      verified: !!row.verified,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    } : null;
  }

  async upsertEmailVerification(email, { codeHash, expiresAt, purpose }) {
    await this.pool.query(
      `INSERT INTO sdk_email_verifications (email, code_hash, expires_at, purpose, attempts, verified, created_at)
       VALUES (?, ?, ?, ?, 0, 0, ?)
       ON DUPLICATE KEY UPDATE code_hash = VALUES(code_hash), expires_at = VALUES(expires_at),
         purpose = VALUES(purpose), attempts = 0, verified = 0`,
      [String(email).toLowerCase(), String(codeHash), expiresAt, purpose, toMysqlDate(new Date())]
    );
  }

  async getEmailVerification(email) {
    const [rows] = await this.pool.query('SELECT * FROM sdk_email_verifications WHERE email = ?', [
      String(email).toLowerCase(),
    ]);
    return this.emailVerificationRowToDoc(rows[0]);
  }

  async updateEmailVerification(email, patch) {
    const allowed = {
      attempts: 'attempts',
      verified: 'verified',
      codeHash: 'code_hash',
      expiresAt: 'expires_at',
      purpose: 'purpose',
    };
    const sets = [];
    const values = [];
    for (const [key, column] of Object.entries(allowed)) {
      if (patch[key] !== undefined) {
        sets.push(`${column} = ?`);
        values.push(typeof patch[key] === 'boolean' ? (patch[key] ? 1 : 0) : patch[key]);
      }
    }
    if (!sets.length) return;
    values.push(String(email).toLowerCase());
    await this.pool.query(`UPDATE sdk_email_verifications SET ${sets.join(', ')} WHERE email = ?`, values);
  }

  async deleteEmailVerification(email) {
    await this.pool.query('DELETE FROM sdk_email_verifications WHERE email = ?', [String(email).toLowerCase()]);
  }

  loginCodeRowToDoc(row) {
    return row ? {
      username: row.username,
      uid: row.uid,
      codeHash: row.code_hash,
      expiresAt: row.expires_at,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
      usedAt: row.used_at ? new Date(row.used_at).toISOString() : null,
    } : null;
  }

  async upsertLoginCode(username, { codeHash, expiresAt, uid }) {
    await this.pool.query(
      `INSERT INTO sdk_login_codes (username, uid, code_hash, expires_at, created_at, used_at)
       VALUES (?, ?, ?, ?, ?, NULL)
       ON DUPLICATE KEY UPDATE uid = VALUES(uid), code_hash = VALUES(code_hash),
         expires_at = VALUES(expires_at), used_at = NULL`,
      [String(username), String(uid), String(codeHash), expiresAt, toMysqlDate(new Date())]
    );
  }

  async getLoginCode(username) {
    const [rows] = await this.pool.query('SELECT * FROM sdk_login_codes WHERE username = ?', [String(username)]);
    return this.loginCodeRowToDoc(rows[0]);
  }

  async consumeLoginCode(username, code) {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query('SELECT * FROM sdk_login_codes WHERE username = ? FOR UPDATE', [String(username)]);
      const doc = rows[0];
      if (!doc || doc.used_at || !safeEqual(doc.code_hash, hashToken(code)) || doc.expires_at <= Date.now()) {
        await conn.rollback();
        return { ok: false, reason: 'not_found' };
      }
      await conn.query('DELETE FROM sdk_login_codes WHERE username = ?', [String(username)]);
      await conn.commit();
      return { ok: true, uid: doc.uid };
    } catch (e) {
      await conn.rollback().catch(() => {});
      throw e;
    } finally {
      conn.release();
    }
  }

  async deleteLoginCode(username) {
    await this.pool.query('DELETE FROM sdk_login_codes WHERE username = ?', [String(username)]);
  }

  async addAudit(entry) {
    await this.pool.query(
      'INSERT INTO sdk_audit_logs (action, target_uid, detail, ip, at) VALUES (?, ?, ?, ?, ?)',
      [
        entry.action,
        entry.targetUid !== undefined && entry.targetUid !== null ? String(entry.targetUid) : null,
        entry.detail ? JSON.stringify(entry.detail) : null,
        entry.ip || null,
        toMysqlDate(entry.at || Date.now()),
      ]
    );
  }

  async listAudit({ limit = 100, offset = 0 } = {}) {
    const [rows] = await this.pool.query(
      'SELECT * FROM sdk_audit_logs ORDER BY at DESC, id DESC LIMIT ? OFFSET ?',
      [Number(limit), Number(offset)]
    );
    return rows.map((row) => ({
      id: String(row.id),
      action: row.action,
      targetUid: row.target_uid || null,
      detail: parseJson(row.detail, null),
      ip: row.ip || null,
      at: row.at ? new Date(row.at).toISOString() : null,
    }));
  }

  adminRowToDoc(row) {
    return row ? {
      username: row.username,
      passwordHash: row.password_hash,
      role: row.role,
      failedLoginCount: row.failed_login_count,
      lockUntil: row.lock_until,
      lockLevel: row.lock_level,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    } : null;
  }

  async createAdmin({ username, passwordHash, role = 'admin' }) {
    const doc = {
      username,
      passwordHash,
      role,
      failedLoginCount: 0,
      lockUntil: 0,
      lockLevel: 0,
      createdAt: new Date().toISOString(),
    };
    await this.pool.query(
      `INSERT INTO sdk_admins (username, password_hash, role, failed_login_count, lock_level, lock_until, created_at)
       VALUES (?, ?, ?, 0, 0, 0, ?)`,
      [username, passwordHash, role, toMysqlDate(doc.createdAt)]
    );
    return doc;
  }

  async getAdminByName(username) {
    const [rows] = await this.pool.query('SELECT * FROM sdk_admins WHERE username = ?', [username]);
    return this.adminRowToDoc(rows[0]);
  }

  async listAdmins() {
    const [rows] = await this.pool.query('SELECT * FROM sdk_admins ORDER BY username');
    return rows.map((row) => this.adminRowToDoc(row));
  }

  async updateAdmin(admin) {
    await this.pool.query(
      `UPDATE sdk_admins SET password_hash = ?, role = ?, failed_login_count = ?,
         lock_level = ?, lock_until = ?
       WHERE username = ?`,
      [
        admin.passwordHash,
        admin.role,
        admin.failedLoginCount || 0,
        admin.lockLevel || 0,
        admin.lockUntil || 0,
        admin.username,
      ]
    );
  }

  async removeAdmin(username) {
    await this.pool.query('DELETE FROM sdk_admins WHERE username = ?', [username]);
  }

  adminPendingRowToDoc(row) {
    return row ? {
      username: row.username,
      passwordHash: row.password_hash,
      role: row.role,
      code: row.code,
      expiresAt: row.expires_at,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    } : null;
  }

  async createAdminPending({ username, passwordHash, role = 'admin', code, expiresAt }) {
    await this.pool.query(
      `INSERT INTO sdk_admin_pending (username, password_hash, role, code, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [username, passwordHash, role, code, expiresAt, toMysqlDate(new Date())]
    );
  }

  async getAdminPendingByCode(code) {
    const [rows] = await this.pool.query('SELECT * FROM sdk_admin_pending WHERE code = ?', [code]);
    return this.adminPendingRowToDoc(rows[0]);
  }

  async removeAdminPending(username) {
    await this.pool.query('DELETE FROM sdk_admin_pending WHERE username = ?', [username]);
  }

  adminSessionRowToDoc(row) {
    return row ? {
      token: row.token,
      adminUsername: row.admin_username,
      expiresAt: row.expires_at,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    } : null;
  }

  async createAdminSession({ token, adminUsername, expiresAt }) {
    await this.pool.query(
      'INSERT INTO sdk_admin_sessions (token, admin_username, expires_at, created_at) VALUES (?, ?, ?, ?)',
      [hashToken(token), adminUsername, expiresAt, toMysqlDate(new Date())]
    );
  }

  async getAdminSession(token) {
    const hashed = hashToken(token);
    const [rows] = await this.pool.query('SELECT * FROM sdk_admin_sessions WHERE token = ?', [hashed]);
    const doc = this.adminSessionRowToDoc(rows[0]);
    if (!doc) return null;
    if (doc.expiresAt <= Date.now()) {
      await this.pool.query('DELETE FROM sdk_admin_sessions WHERE token = ?', [hashed]);
      return null;
    }
    return doc;
  }

  async deleteAdminSession(token) {
    await this.pool.query('DELETE FROM sdk_admin_sessions WHERE token = ?', [hashToken(token)]);
  }

  webSessionRowToDoc(row) {
    return row ? {
      token: row.token,
      uid: row.uid,
      expiresAt: row.expires_at,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    } : null;
  }

  async createWebSession({ token, uid, expiresAt }) {
    await this.pool.query(
      'INSERT INTO sdk_web_sessions (token, uid, expires_at, created_at) VALUES (?, ?, ?, ?)',
      [hashToken(token), String(uid), expiresAt, toMysqlDate(new Date())]
    );
  }

  async getWebSession(token) {
    const hashed = hashToken(token);
    const [rows] = await this.pool.query('SELECT * FROM sdk_web_sessions WHERE token = ?', [hashed]);
    const doc = this.webSessionRowToDoc(rows[0]);
    if (!doc) return null;
    if (doc.expiresAt <= Date.now()) {
      await this.pool.query('DELETE FROM sdk_web_sessions WHERE token = ?', [hashed]);
      return null;
    }
    return doc;
  }

  async deleteWebSession(token) {
    await this.pool.query('DELETE FROM sdk_web_sessions WHERE token = ?', [hashToken(token)]);
  }

  passwordResetRowToDoc(row) {
    return row ? {
      tokenHash: row.token_hash,
      uid: row.uid,
      expiresAt: row.expires_at,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    } : null;
  }

  async createPasswordReset({ tokenHash, uid, expiresAt }) {
    await this.pool.query(
      'INSERT INTO sdk_password_resets (token_hash, uid, expires_at, created_at) VALUES (?, ?, ?, ?)',
      [tokenHash, String(uid), expiresAt, toMysqlDate(new Date())]
    );
  }

  async getPasswordReset(tokenHash) {
    const [rows] = await this.pool.query('SELECT * FROM sdk_password_resets WHERE token_hash = ?', [tokenHash]);
    const doc = this.passwordResetRowToDoc(rows[0]);
    if (!doc) return null;
    if (doc.expiresAt <= Date.now()) {
      await this.pool.query('DELETE FROM sdk_password_resets WHERE token_hash = ?', [tokenHash]);
      return null;
    }
    return doc;
  }

  async deletePasswordReset(tokenHash) {
    await this.pool.query('DELETE FROM sdk_password_resets WHERE token_hash = ?', [tokenHash]);
  }

  async consumePasswordReset(tokenHash) {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query(
        'SELECT * FROM sdk_password_resets WHERE token_hash = ? FOR UPDATE',
        [tokenHash]
      );
      await conn.query('DELETE FROM sdk_password_resets WHERE token_hash = ?', [tokenHash]);
      await conn.commit();
      const doc = this.passwordResetRowToDoc(rows[0]);
      if (!doc || doc.expiresAt <= Date.now()) return null;
      return doc;
    } catch (e) {
      await conn.rollback().catch(() => {});
      throw e;
    } finally {
      conn.release();
    }
  }
}

module.exports = { MySQLStore };
