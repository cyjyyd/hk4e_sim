'use strict';

const { MongoClient } = require('mongodb');
const { hashToken, isHashed } = require('./token-utils');

class MongoDBStore {
  constructor({ connectionUri, database, collection }) {
    this.connectionUri = connectionUri || 'mongodb://localhost:27017';
    this.database = database || 'hk4e_sdk_gio';
    this.collectionName = collection || 'accounts';
    this.client = null;
    this.accounts = null;
  }

  async init() {
    this.client = new MongoClient(this.connectionUri, { serverSelectionTimeoutMS: 5000 });
    await this.client.connect();
    const db = this.client.db(this.database);
    this.accounts = db.collection(this.collectionName);
    await this.accounts.createIndex({ username: 1 }, { unique: true });
    await this.normalizeTokens();
  }

  docToAccount(doc) {
    if (!doc) return null;
    return {
      id: String(doc._id),
      username: doc.username,
      passwordHash: doc.passwordHash || null,
      email: doc.email || '',
      token: doc.token || null,
      sessionKey: doc.sessionKey || null,
      permissions: Array.isArray(doc.permissions) ? doc.permissions : [],
      reservedPlayerId: doc.reservedPlayerId || 0,
      failedLoginCount: doc.failedLoginCount || 0,
      lockUntil: doc.lockUntil || 0,
      lockLevel: doc.lockLevel || 0,
      banUntil: doc.banUntil || 0,
      banReason: doc.banReason || null,
      cheatCount: doc.cheatCount || 0,
      boundDevices: Array.isArray(doc.boundDevices) ? doc.boundDevices : [],
      sessionKeyExpiresAt: doc.sessionKeyExpiresAt || 0,
      createdAt: doc.createdAt || null,
    };
  }

  async getAccountByName(username) {
    return this.docToAccount(await this.accounts.findOne({ username }));
  }

  async getAccountById(id) {
    return this.docToAccount(await this.accounts.findOne({ _id: String(id) }));
  }

  async getAccountByEmail(email) {
    if (!email) return null;
    return this.docToAccount(await this.accounts.findOne({ email }));
  }

  async listAccounts() {
    const docs = await this.accounts.find({}).sort({ _id: 1 }).toArray();
    return docs.map((doc) => this.docToAccount(doc));
  }

  async nextId() {
    const docs = await this.accounts.find({}, { projection: { _id: 1 } }).toArray();
    let max = 0;
    for (const doc of docs) {
      const n = Number(doc._id);
      if (Number.isFinite(n) && n > max) max = n;
    }
    return max + 1;
  }

  async createAccount({ username, passwordHash, email = '', reservedPlayerId = 0, id = null }) {
    const accountId = id !== null ? String(id) : String(await this.nextId());
    const doc = {
      _id: accountId,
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
    await this.accounts.insertOne(doc);
    return this.docToAccount(doc);
  }

  async updateAccount(account) {
    const { id, ...rest } = account;
    await this.accounts.replaceOne({ _id: String(id) }, { ...rest, _id: String(id) });
  }

  async removeAccount(id) {
    const uid = String(id);
    await this.accounts.deleteOne({ _id: uid });
    await this.client.db(this.database).collection('login_codes').deleteMany({ uid });
    await this.client.db(this.database).collection('web_sessions').deleteMany({ uid });
    await this.client.db(this.database).collection('password_resets').deleteMany({ uid });
  }

  async getSetting(key) {
    const doc = await this.client.db(this.database).collection('settings').findOne({ _id: String(key) });
    return doc ? doc.value : null;
  }

  async setSetting(key, value) {
    await this.client
      .db(this.database)
      .collection('settings')
      .updateOne({ _id: String(key) }, { $set: { value } }, { upsert: true });
  }

  async createInviteCode({ codeHash, maxUses = 1, expiresAt, createdBy = null, note = null }) {
    const doc = {
      _id: String(codeHash),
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
    await this.client.db(this.database).collection('invite_codes').insertOne(doc);
    return doc;
  }

  async getInviteByCodeHash(codeHash) {
    const doc = await this.client.db(this.database).collection('invite_codes').findOne({ _id: String(codeHash) });
    return doc || null;
  }

  async listInviteCodes() {
    return this.client
      .db(this.database)
      .collection('invite_codes')
      .find({})
      .sort({ createdAt: -1 })
      .toArray();
  }

  async markInviteUsed(codeHash, uid) {
    const col = this.client.db(this.database).collection('invite_codes');
    const doc = await col.findOne({ _id: String(codeHash) });
    if (!doc || doc.status !== 'unused') return false;
    const res = await col.findOneAndUpdate(
      { _id: String(codeHash), status: 'unused', usedCount: { $lt: doc.maxUses } },
      { $inc: { usedCount: 1 }, $push: { usedBy: String(uid) } },
      { returnDocument: 'after' }
    );
    if (!res.value) return false;
    if (res.value.usedCount >= res.value.maxUses) {
      await col.updateOne({ _id: String(codeHash) }, { $set: { status: 'used' } });
    }
    return true;
  }

  async revokeInvite(codeHash) {
    await this.client
      .db(this.database)
      .collection('invite_codes')
      .updateOne({ _id: String(codeHash) }, { $set: { status: 'disabled' } });
  }

  async upsertEmailVerification(email, { codeHash, expiresAt, purpose }) {
    await this.client.db(this.database).collection('email_verifications').updateOne(
      { _id: String(email).toLowerCase() },
      {
        $set: {
          codeHash: String(codeHash),
          expiresAt,
          purpose,
          attempts: 0,
          verified: false,
          createdAt: new Date().toISOString(),
        },
      },
      { upsert: true }
    );
  }

  async getEmailVerification(email) {
    const doc = await this.client
      .db(this.database)
      .collection('email_verifications')
      .findOne({ _id: String(email).toLowerCase() });
    return doc || null;
  }

  async updateEmailVerification(email, patch) {
    await this.client
      .db(this.database)
      .collection('email_verifications')
      .updateOne({ _id: String(email).toLowerCase() }, { $set: patch });
  }

  async deleteEmailVerification(email) {
    await this.client
      .db(this.database)
      .collection('email_verifications')
      .deleteOne({ _id: String(email).toLowerCase() });
  }

  async upsertLoginCode(username, { codeHash, expiresAt, uid }) {
    await this.client
      .db(this.database)
      .collection('login_codes')
      .updateOne(
        { _id: String(username) },
        {
          $set: {
            username: String(username),
            uid: String(uid),
            codeHash: String(codeHash),
            expiresAt,
            createdAt: new Date().toISOString(),
            usedAt: null,
          },
        },
        { upsert: true }
      );
  }

  async getLoginCode(username) {
    return this.client
      .db(this.database)
      .collection('login_codes')
      .findOne({ _id: String(username) });
  }

  async consumeLoginCode(username, code) {
    const doc = await this.client
      .db(this.database)
      .collection('login_codes')
      .findOneAndDelete({
        _id: String(username),
        codeHash: hashToken(code),
        expiresAt: { $gt: Date.now() },
      });
    if (!doc) return { ok: false, reason: 'not_found' };
    return { ok: true, uid: doc.uid };
  }

  async deleteLoginCode(username) {
    await this.client
      .db(this.database)
      .collection('login_codes')
      .deleteOne({ _id: String(username) });
  }

  async normalizeTokens() {
    const docs = await this.accounts
      .find({ $or: [{ sessionKey: { $exists: true, $nin: [null] } }, { token: { $exists: true, $nin: [null] } }] })
      .toArray();
    for (const doc of docs) {
      if (doc.sessionKey && !isHashed(doc.sessionKey)) {
        await this.accounts.updateOne({ _id: doc._id }, { $set: { sessionKey: hashToken(doc.sessionKey) } });
      }
      if (doc.token && !isHashed(doc.token)) {
        await this.accounts.updateOne({ _id: doc._id }, { $set: { token: hashToken(doc.token) } });
      }
    }
  }

  async addAudit(entry) {
    const db = this.client.db(this.database);
    await db.collection('audit_logs').insertOne({ ...entry, at: new Date() });
  }

  async listAudit({ limit = 100, offset = 0 } = {}) {
    const db = this.client.db(this.database);
    const docs = await db
      .collection('audit_logs')
      .find({})
      .sort({ at: -1 })
      .skip(offset)
      .limit(limit)
      .toArray();
    return docs.map((doc) => ({ ...doc, at: doc.at ? doc.at.toISOString() : null }));
  }

  async createAdmin({ username, passwordHash, role = 'admin' }) {
    const doc = {
      _id: username,
      username,
      passwordHash,
      role,
      failedLoginCount: 0,
      lockUntil: 0,
      lockLevel: 0,
      createdAt: new Date().toISOString(),
    };
    await this.client.db(this.database).collection('admins').insertOne(doc);
    return doc;
  }

  async getAdminByName(username) {
    const doc = await this.client.db(this.database).collection('admins').findOne({ _id: username });
    return doc || null;
  }

  async listAdmins() {
    return this.client.db(this.database).collection('admins').find({}).sort({ _id: 1 }).toArray();
  }

  async updateAdmin(admin) {
    const { username, ...rest } = admin;
    await this.client.db(this.database).collection('admins').replaceOne(
      { _id: username },
      { ...rest, username, _id: username }
    );
  }

  async removeAdmin(username) {
    await this.client.db(this.database).collection('admins').deleteOne({ _id: username });
  }

  async createAdminPending({ username, passwordHash, role = 'admin', code, expiresAt }) {
    await this.client.db(this.database).collection('admin_pending').insertOne({
      _id: username,
      username,
      passwordHash,
      role,
      code,
      expiresAt,
      createdAt: new Date().toISOString(),
    });
  }

  async getAdminPendingByCode(code) {
    const doc = await this.client.db(this.database).collection('admin_pending').findOne({ code });
    return doc || null;
  }

  async removeAdminPending(username) {
    await this.client.db(this.database).collection('admin_pending').deleteOne({ _id: username });
  }

  async createAdminSession({ token, adminUsername, expiresAt }) {
    await this.client.db(this.database).collection('admin_sessions').insertOne({
      _id: token,
      adminUsername,
      expiresAt,
      createdAt: new Date().toISOString(),
    });
  }

  async getAdminSession(token) {
    const col = this.client.db(this.database).collection('admin_sessions');
    const doc = await col.findOne({ _id: token });
    if (!doc) return null;
    if (doc.expiresAt <= Date.now()) {
      await col.deleteOne({ _id: token });
      return null;
    }
    return doc;
  }

  async deleteAdminSession(token) {
    await this.client.db(this.database).collection('admin_sessions').deleteOne({ _id: token });
  }

  async createWebSession({ token, uid, expiresAt }) {
    await this.client.db(this.database).collection('web_sessions').insertOne({
      _id: token,
      uid: String(uid),
      expiresAt,
      createdAt: new Date().toISOString(),
    });
  }

  async getWebSession(token) {
    const col = this.client.db(this.database).collection('web_sessions');
    const doc = await col.findOne({ _id: token });
    if (!doc) return null;
    if (doc.expiresAt <= Date.now()) {
      await col.deleteOne({ _id: token });
      return null;
    }
    return doc;
  }

  async deleteWebSession(token) {
    await this.client.db(this.database).collection('web_sessions').deleteOne({ _id: token });
  }

  async createPasswordReset({ tokenHash, uid, expiresAt }) {
    await this.client.db(this.database).collection('password_resets').insertOne({
      _id: tokenHash,
      uid: String(uid),
      expiresAt,
      createdAt: new Date().toISOString(),
    });
  }

  async getPasswordReset(tokenHash) {
    const col = this.client.db(this.database).collection('password_resets');
    const doc = await col.findOne({ _id: tokenHash });
    if (!doc) return null;
    if (doc.expiresAt <= Date.now()) {
      await col.deleteOne({ _id: tokenHash });
      return null;
    }
    return doc;
  }

  async deletePasswordReset(tokenHash) {
    await this.client.db(this.database).collection('password_resets').deleteOne({ _id: tokenHash });
  }

  async close() {
    if (this.client) await this.client.close();
  }
}

module.exports = { MongoDBStore };
