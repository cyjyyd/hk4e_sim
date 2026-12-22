'use strict';

const fs = require('fs');
const path = require('path');
const { hashToken, isHashed, safeEqual, PREFIX } = require('./token-utils');

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch (e) {
    return fallback;
  }
}

function isSqliteFile(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(16);
    fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    return buf.toString('utf8') === 'SQLite format 3\u0000';
  } catch (e) {
    return false;
  }
}

class SQLiteStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.jsonPath =
      path.extname(filePath).toLowerCase() === '.json'
        ? filePath
        : filePath.replace(/\.(db|sqlite)$/i, '.json');
    this.settingsPath = path.join(
      path.dirname(this.jsonPath),
      `${path.basename(this.jsonPath, path.extname(this.jsonPath))}-settings.json`
    );
    this.db = null;
    this.pendingJson = null;
    this.pendingSettings = null;
  }

  async init() {
    const Database = require('better-sqlite3');
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });

    if (
      path.extname(this.filePath).toLowerCase() === '.json' &&
      fs.existsSync(this.filePath) &&
      !isSqliteFile(this.filePath)
    ) {
      const backupPath = `${this.filePath}.pre-sqlite.bak`;
      fs.renameSync(this.filePath, backupPath);
      try {
        this.pendingJson = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
      } catch (e) {
        this.pendingJson = null;
      }
    }

    this.db = new Database(this.filePath);
    this.db.pragma('journal_mode = WAL');
    this.ensureSchema();
    this.migrateFromJson();
    this.normalizeTokens();
    this.normalizeSessions();
  }

  ensureSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT,
        email TEXT,
        token TEXT,
        session_key TEXT,
        permissions TEXT,
        reserved_player_id INTEGER,
        locale TEXT,
        failed_login_count INTEGER NOT NULL DEFAULT 0,
        lock_level INTEGER NOT NULL DEFAULT 0,
        lock_until INTEGER NOT NULL DEFAULT 0,
        ban_until INTEGER NOT NULL DEFAULT 0,
        ban_reason TEXT,
        ban_start_time INTEGER NOT NULL DEFAULT 0,
        ban_end_time INTEGER NOT NULL DEFAULT 0,
        is_banned INTEGER NOT NULL DEFAULT 0,
        cheat_count INTEGER NOT NULL DEFAULT 0,
        bound_devices TEXT,
        session_key_expires_at INTEGER NOT NULL DEFAULT 0,
        created_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_accounts_email ON accounts(email);
      CREATE INDEX IF NOT EXISTS idx_accounts_session_key ON accounts(session_key);
      CREATE INDEX IF NOT EXISTS idx_accounts_token ON accounts(token);

      CREATE TABLE IF NOT EXISTS settings (
        setting_key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS invite_codes (
        code_hash TEXT PRIMARY KEY,
        max_uses INTEGER NOT NULL DEFAULT 1,
        used_count INTEGER NOT NULL DEFAULT 0,
        used_by TEXT,
        status TEXT NOT NULL DEFAULT 'unused',
        expires_at INTEGER NOT NULL,
        created_by TEXT,
        note TEXT,
        created_at TEXT
      );
      CREATE TABLE IF NOT EXISTS email_verifications (
        email TEXT PRIMARY KEY,
        code_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        purpose TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        verified INTEGER NOT NULL DEFAULT 0,
        created_at TEXT
      );
      CREATE TABLE IF NOT EXISTS login_codes (
        username TEXT PRIMARY KEY,
        uid TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at TEXT,
        used_at TEXT
      );
      CREATE TABLE IF NOT EXISTS admins (
        username TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'admin',
        failed_login_count INTEGER NOT NULL DEFAULT 0,
        lock_level INTEGER NOT NULL DEFAULT 0,
        lock_until INTEGER NOT NULL DEFAULT 0,
        created_at TEXT
      );
      CREATE TABLE IF NOT EXISTS admin_pending (
        username TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'admin',
        code TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at TEXT
      );
      CREATE TABLE IF NOT EXISTS admin_sessions (
        token TEXT PRIMARY KEY,
        admin_username TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at TEXT
      );
      CREATE TABLE IF NOT EXISTS web_sessions (
        token TEXT PRIMARY KEY,
        uid TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_web_sessions_uid ON web_sessions(uid);
      CREATE TABLE IF NOT EXISTS password_resets (
        token_hash TEXT PRIMARY KEY,
        uid TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_password_resets_uid ON password_resets(uid);
      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action TEXT NOT NULL,
        target_uid TEXT,
        detail TEXT,
        ip TEXT,
        at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_logs_at ON audit_logs(at);
    `);
  }

  migrateFromJson() {
    const insert = this.db.prepare(`
      INSERT OR REPLACE INTO accounts (
        id, username, password_hash, email, token, session_key, permissions,
        reserved_player_id, locale, failed_login_count, lock_level, lock_until,
        ban_until, ban_reason, ban_start_time, ban_end_time, is_banned, cheat_count,
        bound_devices, session_key_expires_at, created_at
      ) VALUES (
        @id, @username, @passwordHash, @email, @token, @sessionKey, @permissions,
        @reservedPlayerId, @locale, @failedLoginCount, @lockLevel, @lockUntil,
        @banUntil, @banReason, @banStartTime, @banEndTime, @isBanned, @cheatCount,
        @boundDevices, @sessionKeyExpiresAt, @createdAt
      )
    `);

    let data = this.pendingJson;
    if (data === null && this.jsonPath && this.jsonPath !== this.filePath && fs.existsSync(this.jsonPath)) {
      try {
        data = JSON.parse(fs.readFileSync(this.jsonPath, 'utf8'));
      } catch (e) {
        data = null;
      }
    }
    if (data) {
      const count = this.db.prepare('SELECT COUNT(*) AS c FROM accounts').get().c;
      if (count === 0) {
        for (const account of Object.values(data)) {
          if (!account || !account.id || !account.username) continue;
          insert.run({
            id: String(account.id),
            username: account.username,
            passwordHash: account.passwordHash || null,
            email: account.email || '',
            token: account.token || null,
            sessionKey: account.sessionKey || null,
            permissions: JSON.stringify(account.permissions || []),
            reservedPlayerId: account.reservedPlayerId || 0,
            locale: account.locale || '',
            failedLoginCount: account.failedLoginCount || 0,
            lockLevel: account.lockLevel || 0,
            lockUntil: account.lockUntil || 0,
            banUntil: account.banUntil || 0,
            banReason: account.banReason || null,
            banStartTime: account.banStartTime || 0,
            banEndTime: account.banEndTime || 0,
            isBanned: account.isBanned ? 1 : 0,
            cheatCount: account.cheatCount || 0,
            boundDevices: JSON.stringify(account.boundDevices || []),
            sessionKeyExpiresAt: account.sessionKeyExpiresAt || 0,
            createdAt: account.createdAt || null,
          });
        }
      }
    }

    let settings = this.pendingSettings;
    if (settings === null && fs.existsSync(this.settingsPath)) {
      try {
        settings = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8'));
      } catch (e) {
        settings = null;
      }
    }
    if (settings) {
      const setSetting = this.db.prepare(
        'INSERT INTO settings (setting_key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      );
      const now = new Date().toISOString();
      for (const [key, value] of Object.entries(settings)) {
        setSetting.run(String(key), JSON.stringify(value), now);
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
      createdAt: row.created_at || null,
    };
  }

  docToAccount(row) {
    return this.rowToAccount(row);
  }

  async getAccountByName(username) {
    return this.rowToAccount(this.db.prepare('SELECT * FROM accounts WHERE username = ?').get(username));
  }

  async getAccountById(id) {
    return this.rowToAccount(this.db.prepare('SELECT * FROM accounts WHERE id = ?').get(String(id)));
  }

  async getAccountByEmail(email) {
    if (!email) return null;
    return this.rowToAccount(this.db.prepare('SELECT * FROM accounts WHERE email = ? LIMIT 1').get(email));
  }

  async listAccounts() {
    return this.db.prepare('SELECT * FROM accounts ORDER BY CAST(id AS INTEGER)').all().map((r) => this.rowToAccount(r));
  }

  async searchAccounts(query, limit = 500) {
    const cap = Math.min(1000, Math.max(1, Number(limit) || 500));
    const q = String(query || '').trim().toLowerCase();
    if (!q) {
      return this.db
        .prepare('SELECT * FROM accounts ORDER BY CAST(id AS INTEGER) LIMIT ?')
        .all(cap)
        .map((r) => this.rowToAccount(r));
    }
    const like = `%${q.replace(/[%_]/g, '')}%`;
    return this.db
      .prepare(
        `SELECT * FROM accounts
         WHERE CAST(id AS TEXT) LIKE ? OR LOWER(username) LIKE ?
         ORDER BY CAST(id AS INTEGER) LIMIT ?`
      )
      .all(like, like, cap)
      .map((r) => this.rowToAccount(r));
  }

  async nextId() {
    const row = this.db.prepare('SELECT COALESCE(MAX(CAST(id AS INTEGER)), 0) + 1 AS next_id FROM accounts').get();
    return Number(row.next_id);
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
      locale: '',
      failedLoginCount: 0,
      lockUntil: 0,
      lockLevel: 0,
      banUntil: 0,
      banReason: null,
      banStartTime: 0,
      banEndTime: 0,
      isBanned: false,
      cheatCount: 0,
      boundDevices: [],
      sessionKeyExpiresAt: 0,
      createdAt: new Date().toISOString(),
    };
    this.db.prepare(`
      INSERT INTO accounts (
        id, username, password_hash, email, permissions, reserved_player_id, locale,
        failed_login_count, lock_level, lock_until, ban_until, ban_reason,
        ban_start_time, ban_end_time, is_banned, cheat_count, bound_devices,
        session_key_expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, NULL, 0, 0, 0, 0, ?, 0, ?)
    `).run(
      accountId,
      username,
      passwordHash,
      email,
      JSON.stringify([]),
      reservedPlayerId,
      '',
      JSON.stringify([]),
      account.createdAt
    );
    return account;
  }

  async updateAccount(account) {
    const isBanned = account.isBanned || (account.banUntil && account.banUntil > Date.now()) ? 1 : 0;
    this.db.prepare(`
      UPDATE accounts SET
        password_hash = ?, email = ?, token = ?, session_key = ?, permissions = ?,
        reserved_player_id = ?, locale = ?, failed_login_count = ?, lock_level = ?,
        lock_until = ?, ban_until = ?, ban_reason = ?, ban_start_time = ?,
        ban_end_time = ?, is_banned = ?, cheat_count = ?, bound_devices = ?,
        session_key_expires_at = ?
      WHERE id = ?
    `).run(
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
      String(account.id)
    );
  }

  async removeAccount(id) {
    const uid = String(id);
    this.db.prepare('DELETE FROM accounts WHERE id = ?').run(uid);
    this.db.prepare('DELETE FROM web_sessions WHERE uid = ?').run(uid);
    this.db.prepare('DELETE FROM password_resets WHERE uid = ?').run(uid);
    this.db.prepare('DELETE FROM login_codes WHERE uid = ?').run(uid);
  }

  async normalizeTokens() {
    const rows = this.db
      .prepare('SELECT id, session_key, token FROM accounts WHERE session_key IS NOT NULL OR token IS NOT NULL')
      .all();
    for (const row of rows) {
      if (row.session_key && !isHashed(row.session_key)) {
        this.db.prepare('UPDATE accounts SET session_key = ? WHERE id = ?').run(hashToken(row.session_key), row.id);
      }
      if (row.token && !isHashed(row.token)) {
        this.db.prepare('UPDATE accounts SET token = ? WHERE id = ?').run(hashToken(row.token), row.id);
      }
    }
  }

  async normalizeSessions() {
    const migrate = (table) => {
      const rows = this.db.prepare(`SELECT token FROM ${table} WHERE token NOT LIKE ?`).all(`${PREFIX}%`);
      const update = this.db.prepare(`UPDATE ${table} SET token = ? WHERE token = ?`);
      for (const row of rows) {
        update.run(hashToken(row.token), row.token);
      }
    };
    migrate('admin_sessions');
    migrate('web_sessions');
  }

  async getSetting(key) {
    const row = this.db.prepare('SELECT value FROM settings WHERE setting_key = ?').get(String(key));
    if (!row) return null;
    return parseJson(row.value, row.value);
  }

  async setSetting(key, value) {
    this.db.prepare(
      'INSERT INTO settings (setting_key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    ).run(String(key), JSON.stringify(value), new Date().toISOString());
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
      createdAt: row.created_at,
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
    this.db.prepare(`
      INSERT INTO invite_codes (code_hash, max_uses, used_count, used_by, status, expires_at, created_by, note, created_at)
      VALUES (?, ?, 0, ?, 'unused', ?, ?, ?, ?)
    `).run(doc.codeHash, doc.maxUses, JSON.stringify([]), doc.expiresAt, doc.createdBy, doc.note, doc.createdAt);
    return doc;
  }

  async getInviteByCodeHash(codeHash) {
    return this.inviteRowToDoc(this.db.prepare('SELECT * FROM invite_codes WHERE code_hash = ?').get(String(codeHash)));
  }

  async listInviteCodes() {
    return this.db.prepare('SELECT * FROM invite_codes ORDER BY created_at DESC').all().map((r) => this.inviteRowToDoc(r));
  }

  async countInvitesCreatedBySince(username, sinceMs) {
    const sinceIso = new Date(sinceMs).toISOString();
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM invite_codes WHERE created_by = ? AND created_at >= ?')
      .get(String(username || ''), sinceIso);
    return Number(row && row.n) || 0;
  }

  async markInviteUsed(codeHash, uid) {
    const tx = this.db.transaction((code, playerUid) => {
      const doc = this.db.prepare('SELECT * FROM invite_codes WHERE code_hash = ?').get(code);
      if (
        !doc ||
        doc.status !== 'unused' ||
        doc.used_count >= doc.max_uses ||
        Number(doc.expires_at) <= Date.now()
      ) return false;
      const usedBy = parseJson(doc.used_by, []);
      usedBy.push(String(playerUid));
      const usedCount = doc.used_count + 1;
      const status = usedCount >= doc.max_uses ? 'used' : 'unused';
      this.db.prepare('UPDATE invite_codes SET used_count = ?, used_by = ?, status = ? WHERE code_hash = ?')
        .run(usedCount, JSON.stringify(usedBy), status, code);
      return true;
    });
    return tx(String(codeHash), uid);
  }

  async revokeInvite(codeHash) {
    this.db.prepare('UPDATE invite_codes SET status = ? WHERE code_hash = ?').run('disabled', String(codeHash));
  }

  emailVerificationRowToDoc(row) {
    return row ? {
      email: row.email,
      codeHash: row.code_hash,
      expiresAt: row.expires_at,
      purpose: row.purpose,
      attempts: row.attempts,
      verified: !!row.verified,
      createdAt: row.created_at,
    } : null;
  }

  async upsertEmailVerification(email, { codeHash, expiresAt, purpose }) {
    this.db.prepare(`
      INSERT INTO email_verifications (email, code_hash, expires_at, purpose, attempts, verified, created_at)
      VALUES (?, ?, ?, ?, 0, 0, ?)
      ON CONFLICT(email) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at,
        purpose = excluded.purpose, attempts = 0, verified = 0
    `).run(String(email).toLowerCase(), String(codeHash), expiresAt, purpose, new Date().toISOString());
  }

  async getEmailVerification(email) {
    return this.emailVerificationRowToDoc(
      this.db.prepare('SELECT * FROM email_verifications WHERE email = ?').get(String(email).toLowerCase())
    );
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
    this.db.prepare(`UPDATE email_verifications SET ${sets.join(', ')} WHERE email = ?`).run(...values);
  }

  async deleteEmailVerification(email) {
    this.db.prepare('DELETE FROM email_verifications WHERE email = ?').run(String(email).toLowerCase());
  }

  loginCodeRowToDoc(row) {
    return row ? {
      username: row.username,
      uid: row.uid,
      codeHash: row.code_hash,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      usedAt: row.used_at,
    } : null;
  }

  async upsertLoginCode(username, { codeHash, expiresAt, uid }) {
    this.db.prepare(`
      INSERT INTO login_codes (username, uid, code_hash, expires_at, created_at, used_at)
      VALUES (?, ?, ?, ?, ?, NULL)
      ON CONFLICT(username) DO UPDATE SET uid = excluded.uid, code_hash = excluded.code_hash,
        expires_at = excluded.expires_at, used_at = NULL
    `).run(String(username), String(uid), String(codeHash), expiresAt, new Date().toISOString());
  }

  async getLoginCode(username) {
    return this.loginCodeRowToDoc(this.db.prepare('SELECT * FROM login_codes WHERE username = ?').get(String(username)));
  }

  async consumeLoginCode(username, code) {
    const consume = this.db.transaction((name, token) => {
      const doc = this.db.prepare('SELECT * FROM login_codes WHERE username = ?').get(name);
      if (!doc || doc.used_at || !safeEqual(doc.code_hash, hashToken(token)) || doc.expires_at <= Date.now()) {
        return { ok: false, reason: 'not_found' };
      }
      this.db.prepare('DELETE FROM login_codes WHERE username = ?').run(name);
      return { ok: true, uid: doc.uid };
    });
    return consume(String(username), code);
  }

  async deleteLoginCode(username) {
    this.db.prepare('DELETE FROM login_codes WHERE username = ?').run(String(username));
  }

  async addAudit(entry) {
    this.db.prepare('INSERT INTO audit_logs (action, target_uid, detail, ip, at) VALUES (?, ?, ?, ?, ?)').run(
      entry.action,
      entry.targetUid !== undefined && entry.targetUid !== null ? String(entry.targetUid) : null,
      entry.detail ? JSON.stringify(entry.detail) : null,
      entry.ip || null,
      entry.at || new Date().toISOString()
    );
  }

  async listAudit({ limit = 100, offset = 0 } = {}) {
    return this.db
      .prepare('SELECT * FROM audit_logs ORDER BY at DESC, id DESC LIMIT ? OFFSET ?')
      .all(Number(limit), Number(offset))
      .map((row) => ({
        id: String(row.id),
        action: row.action,
        targetUid: row.target_uid || null,
        detail: parseJson(row.detail, null),
        ip: row.ip || null,
        at: row.at || null,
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
      createdAt: row.created_at,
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
    this.db.prepare(`
      INSERT INTO admins (username, password_hash, role, failed_login_count, lock_level, lock_until, created_at)
      VALUES (?, ?, ?, 0, 0, 0, ?)
    `).run(username, passwordHash, role, doc.createdAt);
    return doc;
  }

  async getAdminByName(username) {
    return this.adminRowToDoc(this.db.prepare('SELECT * FROM admins WHERE username = ?').get(username));
  }

  async listAdmins() {
    return this.db.prepare('SELECT * FROM admins ORDER BY username').all().map((r) => this.adminRowToDoc(r));
  }

  async updateAdmin(admin) {
    this.db.prepare(`
      UPDATE admins SET password_hash = ?, role = ?, failed_login_count = ?,
        lock_level = ?, lock_until = ?
      WHERE username = ?
    `).run(
      admin.passwordHash,
      admin.role,
      admin.failedLoginCount || 0,
      admin.lockLevel || 0,
      admin.lockUntil || 0,
      admin.username
    );
  }

  async removeAdmin(username) {
    this.db.prepare('DELETE FROM admins WHERE username = ?').run(username);
  }

  adminPendingRowToDoc(row) {
    return row ? {
      username: row.username,
      passwordHash: row.password_hash,
      role: row.role,
      code: row.code,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    } : null;
  }

  async createAdminPending({ username, passwordHash, role = 'admin', code, expiresAt }) {
    this.db.prepare(`
      INSERT INTO admin_pending (username, password_hash, role, code, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(username, passwordHash, role, code, expiresAt, new Date().toISOString());
  }

  async getAdminPendingByCode(code) {
    return this.adminPendingRowToDoc(this.db.prepare('SELECT * FROM admin_pending WHERE code = ?').get(code));
  }

  async removeAdminPending(username) {
    this.db.prepare('DELETE FROM admin_pending WHERE username = ?').run(username);
  }

  adminSessionRowToDoc(row) {
    return row ? {
      token: row.token,
      adminUsername: row.admin_username,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    } : null;
  }

  async createAdminSession({ token, adminUsername, expiresAt }) {
    this.db.prepare('INSERT INTO admin_sessions (token, admin_username, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(hashToken(token), adminUsername, expiresAt, new Date().toISOString());
  }

  async getAdminSession(token) {
    const doc = this.adminSessionRowToDoc(this.db.prepare('SELECT * FROM admin_sessions WHERE token = ?').get(hashToken(token)));
    if (!doc) return null;
    if (doc.expiresAt <= Date.now()) {
      this.db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(hashToken(token));
      return null;
    }
    return doc;
  }

  async deleteAdminSession(token) {
    this.db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(hashToken(token));
  }

  webSessionRowToDoc(row) {
    return row ? {
      token: row.token,
      uid: row.uid,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    } : null;
  }

  async createWebSession({ token, uid, expiresAt }) {
    this.db.prepare('INSERT INTO web_sessions (token, uid, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(hashToken(token), String(uid), expiresAt, new Date().toISOString());
  }

  async getWebSession(token) {
    const doc = this.webSessionRowToDoc(this.db.prepare('SELECT * FROM web_sessions WHERE token = ?').get(hashToken(token)));
    if (!doc) return null;
    if (doc.expiresAt <= Date.now()) {
      this.db.prepare('DELETE FROM web_sessions WHERE token = ?').run(hashToken(token));
      return null;
    }
    return doc;
  }

  async deleteWebSession(token) {
    this.db.prepare('DELETE FROM web_sessions WHERE token = ?').run(hashToken(token));
  }

  passwordResetRowToDoc(row) {
    return row ? {
      tokenHash: row.token_hash,
      uid: row.uid,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    } : null;
  }

  async createPasswordReset({ tokenHash, uid, expiresAt }) {
    this.db.prepare('INSERT INTO password_resets (token_hash, uid, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(tokenHash, String(uid), expiresAt, new Date().toISOString());
  }

  async getPasswordReset(tokenHash) {
    const doc = this.passwordResetRowToDoc(this.db.prepare('SELECT * FROM password_resets WHERE token_hash = ?').get(tokenHash));
    if (!doc) return null;
    if (doc.expiresAt <= Date.now()) {
      this.db.prepare('DELETE FROM password_resets WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    return doc;
  }

  async deletePasswordReset(tokenHash) {
    this.db.prepare('DELETE FROM password_resets WHERE token_hash = ?').run(tokenHash);
  }

  async consumePasswordReset(tokenHash) {
    const consume = this.db.transaction((hash) => {
      const doc = this.passwordResetRowToDoc(
        this.db.prepare('SELECT * FROM password_resets WHERE token_hash = ?').get(hash)
      );
      this.db.prepare('DELETE FROM password_resets WHERE token_hash = ?').run(hash);
      if (!doc || doc.expiresAt <= Date.now()) return null;
      return doc;
    });
    return consume(tokenHash);
  }

  async close() {
    if (this.db) this.db.close();
    this.db = null;
  }
}

module.exports = { SQLiteStore };
