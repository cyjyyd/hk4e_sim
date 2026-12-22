'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  CUSTOM_CONFIG, loginSuccess, loginFailure, comboSuccess, comboFailure, canned,
} = require('./responses');
const { xorBytes, decryptPassword, randomHex } = require('./crypto-utils');
const { buildQueryRegionList } = require('./proto');
const { hashPasswordAsync, verifyPasswordAsync } = require('./password');
const { allocateUid } = require('./uid');
const { RateLimiter } = require('./rate-limit');
const { RedisRateLimiter } = require('./redis-rate-limit');
const { hashToken, verifyToken, safeEqual } = require('./token-utils');
const { verifyTurnstile } = require('./turnstile');
const { loginPage, pairPage, dashboardPage } = require('./admin-pages');
const { accountLoginPage, accountDashboardPage, forgotPasswordPage, resetPasswordPage } = require('./account-pages');
const { registrationPage } = require('./register-page');
const { sendPasswordResetEmail, sendEmailVerificationCode } = require('./email');
const { createCfAccessVerifier } = require('./cf-access');
const { maintenanceBody } = require('./web-theme');
const { createInviteBatch } = require('./invite-code');
const { createGmApiHandler, DEFAULT_MUIP, DEFAULT_MYSQL, DEFAULT_SSH } = require('../gm/gm-core');
const { logger } = require('./logger');
const { htmlHeaders } = require('./http-security');

const MESSAGES = {
  usernameError: '登录失败，请确认账号/密码是否正确',
  passwordError: '登录失败，请确认账号/密码是否正确',
  passwordLength: '密码必须大于或等于 8 位',
  passwordStorage: '你没有密码，请联系管理员',
  accountCache: '游戏账号缓存信息错误',
  sessionKey: '会话密钥错误',
  serverFull: '服务器人数已满',
};

function asString(value) {
  return typeof value === 'string' ? value : '';
}

// Login protocol fields are strings in every observed client, but a few old
// integrations sent numeric UIDs. Normalize those instead of dropping them.
function asUidString(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'bigint') return value.toString();
  return '';
}

async function passwordMatches(password, stored) {
  try {
    return await verifyPasswordAsync(password || '', stored);
  } catch (e) {
    console.error('[sdk] password verify error:', e.message);
    return false;
  }
}

function normalizePublicHost(host) {
  if (!host) return '';
  return String(host).replace(/^https?:\/\//i, '').split(/[/?#]/)[0].trim().slice(0, 253);
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function clientIp(req) {
  const remote = (req.socket && req.socket.remoteAddress) || '';
  const isLoopback =
    remote === '::1' ||
    remote === '::ffff:127.0.0.1' ||
    remote === '127.0.0.1' ||
    remote === '::';
  if (!isLoopback) return String(remote).slice(0, 64) || 'unknown';
  if (req.headers && req.headers['cf-connecting-ip']) {
    return String(req.headers['cf-connecting-ip']).trim().slice(0, 64);
  }
  const forwarded = req.headers && req.headers['x-forwarded-for'];
  if (forwarded) {
    const hops = String(forwarded).split(',').map((part) => part.trim()).filter(Boolean);
    // Trust the hop appended by the local reverse proxy, not a client-supplied prefix.
    if (hops.length > 0) return hops[hops.length - 1].slice(0, 64);
  }
  return String(remote).slice(0, 64) || 'unknown';
}

function readBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (e) {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function sendCanned(res, status, jsonString) {
  sendText(res, status, jsonString);
}

function maintenancePage(message) {
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>WDGenKit · 维护中</title>
<link rel="icon" type="image/svg+xml" href="/assets/favicon.svg?v=3">
<link rel="icon" type="image/x-icon" href="/assets/favicon.ico?v=3">
<style>${require('./web-theme').themeCss}</style></head>
<body><div class="wrap">${maintenanceBody(message)}</div></body></html>`;
}

function sendHtml(res, status, html) {
  const body = Buffer.isBuffer(html) ? html : Buffer.from(String(html), 'utf8');
  res.writeHead(status, htmlHeaders({ 'Content-Length': body.length }));
  res.end(body);
}

function createRouter({ config, store, keys, state, gameDb, redis }) {
  const { resolve } = require('./config');
  if (!gameDb) throw new Error('gameDb is required (see src/game-db.js)');

  const regCfg = (config.web && config.web.registration) || {};
  const loginCfg = (config.web && config.web.login) || {};
  const adminToken =
    process.env.SDK_ADMIN_TOKEN ||
    (config.admin && config.admin.apiToken) ||
    '';
  const useRedis = !!(config.redis && config.redis.enabled && redis);
  const memoryLimiters = [];
  const mkLimiter = (name) => {
    if (useRedis) {
      return new RedisRateLimiter(redis, `${config.redis.keyPrefix || 'sdk'}:rl:${name}`);
    }
    const limiter = new RateLimiter();
    memoryLimiters.push(limiter);
    return limiter;
  };
  const staticCache = new Map();
  function readCachedFile(filePath) {
    const stat = fs.statSync(filePath);
    const cached = staticCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.data;
    const data = fs.readFileSync(filePath);
    staticCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, data });
    return data;
  }
  let regionListCache = null;

  const registrationLimiter = mkLimiter('register');
  const globalRegistrationLimiter = mkLimiter('register-global');
  const loginIpLimiter = mkLimiter('login-ip');
  const loginAccountLimiter = mkLimiter('login-account');
  const changePasswordLimiter = mkLimiter('change-password');
  const adminPairLimiter = mkLimiter('admin-pair');
  const adminLoginLimiter = mkLimiter('admin-login');
  const forgotLimiter = mkLimiter('forgot');
  const emailCodeLimiter = mkLimiter('email-code');
  const emailCodeIpLimiter = mkLimiter('email-code-ip');
  const usernameCheckLimiter = mkLimiter('username-check');
  const loginCodeLimiter = mkLimiter('login-code');
  const loginCodeIpLimiter = mkLimiter('login-code-ip');
  const regTokens = new Map();
  if (memoryLimiters.length > 0) {
    const cleanupTimer = setInterval(() => {
      for (const limiter of memoryLimiters) limiter.cleanup();
    }, 10 * 60 * 1000);
    if (cleanupTimer.unref) cleanupTimer.unref();
  }
  const cfAccess = createCfAccessVerifier(config);
  const gmHandler = createGmApiHandler({
    dataDir: path.join(resolve('.'), 'gm', 'data'),
    readConfig: async () => {
      const saved = (await store.getSetting('gm_config').catch(() => null)) || {};
      const baseMuip = config.muip || {};
      return {
        bind: { host: '127.0.0.1', port: 8765, ...(saved.bind || {}) },
        muip: { ...DEFAULT_MUIP, ...baseMuip, ...(saved.muip || {}) },
        mysql: { ...DEFAULT_MYSQL, ...(saved.mysql || {}) },
        ssh: { ...DEFAULT_SSH, ...(saved.ssh || {}) },
        templates: Array.isArray(saved.templates) ? saved.templates : [],
        favorites: saved.favorites || {},
      };
    },
    writeConfig: async (cfg) => store.setSetting('gm_config', cfg),
  });

  const maintenanceDefaults = {
    enabled: !!(config.maintenance && config.maintenance.enabled),
    message: (config.maintenance && config.maintenance.message) || '服务器维护中，请稍后再试',
    blockGameLogin: (config.maintenance && config.maintenance.blockGameLogin) !== false,
    blockRegister: (config.maintenance && config.maintenance.blockRegister) !== false,
    blockAccountCenter: !!(config.maintenance && config.maintenance.blockAccountCenter),
  };
  let maintenance = { ...maintenanceDefaults };
  let maintenanceLoaded = false;

  async function ensureMaintenanceLoaded() {
    if (maintenanceLoaded) return;
    try {
      const saved = await store.getSetting('maintenance');
      if (saved && typeof saved === 'object') {
        maintenance = { ...maintenanceDefaults, ...saved };
      }
    } catch (e) {
      // fall back to config defaults
    }
    maintenanceLoaded = true;
  }

  async function maintenanceBlock(req, res, pathname, method) {
    await ensureMaintenanceLoaded();
    if (!maintenance.enabled) return false;
    if (pathname.startsWith('/admins')) return false;
    const isGameAuth =
      pathname === '/hk4e_global/mdk/shield/api/login' ||
      pathname === '/hk4e_global/mdk/shield/api/verify' ||
      pathname === '/hk4e_global/combo/granter/login/v2/login';
    const registrationPath = (config.web && config.web.registration && config.web.registration.path) || '/register';
    const isRegisterPage = method === 'GET' && pathname === registrationPath;
    const isRegisterApi = pathname === '/authentication/register';
    const isAccountCenter =
      pathname.startsWith('/account') ||
      pathname === '/authentication/forgot-password' ||
      pathname === '/authentication/reset-password' ||
      pathname === '/authentication/login' ||
      pathname === '/authentication/logout' ||
      pathname === '/authentication/change_password';
    const isHtml = method === 'GET';
    if (maintenance.blockGameLogin && isGameAuth) {
      sendJson(res, 200, { retcode: 1, message: maintenance.message });
      return true;
    }
    if (maintenance.blockRegister && (isRegisterApi || isRegisterPage)) {
      if (isRegisterPage) {
        sendHtml(res, 200, maintenancePage(maintenance.message));
      } else {
        sendJson(res, 200, { retcode: 1, message: maintenance.message });
      }
      return true;
    }
    if (maintenance.blockAccountCenter && isAccountCenter) {
      if (isHtml) {
        sendHtml(res, 200, maintenancePage(maintenance.message));
      } else {
        sendJson(res, 200, { retcode: 1, message: maintenance.message });
      }
      return true;
    }
    return false;
  }

  async function validateInviteCode(code) {
    if (!code || typeof code !== 'string') return null;
    const invite = await store.getInviteByCodeHash(hashToken(code));
    if (
      !invite ||
      invite.status !== 'unused' ||
      invite.expiresAt <= Date.now() ||
      (Number(invite.usedCount) || 0) >= (Number(invite.maxUses) || 1)
    ) {
      return null;
    }
    return invite;
  }

  async function checkEmailCode(email, code, purpose) {
    if (!email || !code) return { ok: false, reason: 'missing' };
    const ver = await store.getEmailVerification(email);
    if (!ver || ver.purpose !== purpose || ver.expiresAt <= Date.now()) {
      return { ok: false, reason: 'not_found' };
    }
    if (ver.attempts >= (regCfg.emailCodeMaxAttempts || 5)) {
      await store.deleteEmailVerification(email).catch(() => {});
      return { ok: false, reason: 'too_many' };
    }
    if (!safeEqual(ver.codeHash, hashToken(code))) {
      await store.updateEmailVerification(email, { attempts: (ver.attempts || 0) + 1 });
      return { ok: false, reason: 'mismatch' };
    }
    return { ok: true, ver };
  }

  async function checkTurnstileOrRespond(req, res, body, ip) {
    if (!(config.turnstile && config.turnstile.enabled)) return true;
    const ts = await verifyTurnstile(
      body && (body.cf_turnstile_response || body.turnstile),
      ip,
      config
    );
    if (!ts.ok) {
      sendJson(res, 400, { retcode: 1, message: '人机验证未通过，请重试' });
      return false;
    }
    return true;
  }

  async function requestEmailCode({ email, purpose, inviteCode, req }) {
    const ttl = regCfg.emailCodeTtlMs || 600000;
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await store.upsertEmailVerification(email, {
      codeHash: hashToken(code),
      expiresAt: Date.now() + ttl,
      purpose,
    });
    await sendEmailVerificationCode({ config, to: email, code, purpose }).catch((e) => {
      console.error('[email-code] send failed:', e.message);
    });
    await audit('email_code_request', { purpose, email }, req, null);
  }

  function isAdminAuthorized(req) {
    if (!adminToken) return false;
    const auth = req.headers && (req.headers['x-admin-token'] || req.headers.authorization || '');
    const token = String(auth).replace(/^Bearer\s+/i, '').trim();
    return timingSafeEqualStr(token, adminToken);
  }

  async function getAdminFromRequest(req) {
    if (isAdminAuthorized(req)) {
      return { username: 'bootstrap', role: 'superadmin', bootstrap: true };
    }
    const auth = req.headers && req.headers.authorization;
    const token = String(auth || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return null;
    const session = await store.getAdminSession(token);
    if (!session) return null;
    const admin = await store.getAdminByName(session.adminUsername);
    if (!admin) return null;
    return { username: admin.username, role: admin.role };
  }

  async function requireAdmin(req, res, allowedRoles) {
    const admin = await getAdminFromRequest(req);
    if (!admin) {
      sendJson(res, 401, { retcode: 1, message: 'unauthorized' });
      return null;
    }
    if (allowedRoles && !allowedRoles.includes(admin.role)) {
      sendJson(res, 403, { retcode: 1, message: 'forbidden' });
      return null;
    }
    return admin;
  }

  async function requireWebSession(req, res) {
    const auth = req.headers && req.headers.authorization;
    const token = String(auth || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      sendJson(res, 401, { retcode: 1, message: 'unauthorized' });
      return null;
    }
    const session = await store.getWebSession(token);
    if (!session) {
      sendJson(res, 401, { retcode: 1, message: '会话已过期，请重新登录' });
      return null;
    }
    const account = await store.getAccountById(session.uid);
    if (!account) {
      sendJson(res, 401, { retcode: 1, message: '账号不存在' });
      return null;
    }
    return { account, token };
  }

  async function audit(action, detail, req, targetUid) {
    const entry = {
      action,
      targetUid: targetUid || null,
      detail,
      ip: clientIp(req),
      at: new Date().toISOString(),
    };
    if (typeof store.addAudit === 'function') {
      await store.addAudit(entry).catch(() => {});
    } else {
      logger.info('[audit]', JSON.stringify(entry));
    }
  }

  async function inviteUsageToday(username) {
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    if (typeof store.countInvitesCreatedBySince === 'function') {
      return store.countInvitesCreatedBySince(username, start.getTime());
    }
    const invites = await store.listInviteCodes().catch(() => []);
    return invites.filter(
      (inv) =>
        inv.createdBy === username &&
        new Date(inv.createdAt || 0).getTime() >= start.getTime()
    ).length;
  }

  function sanitizeAccount(account) {
    if (!account) return null;
    return {
      id: account.id,
      username: account.username,
      email: account.email || '',
      permissions: account.permissions || [],
      reservedPlayerId: account.reservedPlayerId || 0,
      createdAt: account.createdAt || null,
      passwordSet: !!account.passwordHash,
      locked: !!(account.lockUntil && account.lockUntil > Date.now()),
      banned: !!(account.banUntil && account.banUntil > Date.now()),
      lockUntil: account.lockUntil || 0,
      banUntil: account.banUntil || 0,
      banReason: account.banReason || null,
      cheatCount: account.cheatCount || 0,
      deviceCount: Array.isArray(account.boundDevices) ? account.boundDevices.length : 0,
    };
  }

  async function issueRegToken(ip) {
    const now = Date.now();
    for (const [token, rec] of regTokens) {
      if (rec.expiresAt <= now) regTokens.delete(token);
    }
    const token = crypto.randomBytes(16).toString('hex');
    if (useRedis) {
      await redis.set(`${config.redis.keyPrefix || 'sdk'}:regtoken:${token}`, ip, 'EX', 600);
    } else {
      regTokens.set(token, { ip, expiresAt: now + 10 * 60 * 1000 });
    }
    return token;
  }

  async function consumeRegToken(token, ip) {
    if (!token) return false;
    if (useRedis) {
      const key = `${config.redis.keyPrefix || 'sdk'}:regtoken:${token}`;
      const stored = typeof redis.getdel === 'function' ? await redis.getdel(key) : await redis.get(key);
      if (typeof redis.getdel !== 'function') await redis.del(key);
      return !!stored && stored === ip;
    }
    const rec = regTokens.get(token);
    if (!rec) return false;
    regTokens.delete(token);
    return rec.expiresAt > Date.now() && rec.ip === ip;
  }

  async function rateLimit(limiter, key, cfg) {
    if (!cfg) return { allowed: true, retryAfter: 0 };
    return limiter.hit(key, cfg.count || 0, (cfg.windowSeconds || 60) * 1000);
  }

  function lockoutDuration(level) {
    const lc = config.lockout || {};
    const base = lc.baseMs || 60000;
    const factor = lc.factor || 2;
    const max = lc.maxMs || 86400000;
    return Math.min(base * Math.pow(factor, Math.max(0, level - 1)), max);
  }

  function minutesLeft(until) {
    return Math.max(1, Math.ceil((until - Date.now()) / 60000));
  }

  const LOGIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  async function generateLoginCode(account) {
    const lcCfg = (config.web && config.web.loginCode) || {};
    const length = clampInt(lcCfg.length, 8, 64, 10);
    let code = '';
    for (let i = 0; i < length; i += 1) {
      code += LOGIN_CODE_ALPHABET[crypto.randomInt(LOGIN_CODE_ALPHABET.length)];
    }
    const ttlMs = clampInt(lcCfg.ttlMs, 60000, 3600000, 300000);
    await store.upsertLoginCode(account.username, {
      codeHash: hashToken(code),
      expiresAt: Date.now() + ttlMs,
      uid: account.id,
    });
    return { code, ttlMs };
  }

  function applyDeviceBinding(account, req, body) {
    const dbCfg = config.deviceBinding || {};
    if (!dbCfg.enabled) return { error: null, changed: false };
    const headerId = req.headers && req.headers['x-rpc-device_id'];
    const bodyDevice = body && body.device;
    const platformLike = /^(PC|IOS|ANDROID|PS4|PS5|WEB|CLOUD|CLOUD_THIRD_PARTY|DEFAULT)$/i.test(
      typeof bodyDevice === 'string' ? bodyDevice.trim() : ''
    );
    const bodyId =
      typeof bodyDevice === 'string' && !platformLike
        ? bodyDevice.trim()
        : bodyDevice && (bodyDevice.device_id || bodyDevice.id);
    const deviceId = String(headerId || bodyId || '').slice(0, 128);
    if (!deviceId) return { error: null, changed: false };
    const headerFp = req.headers && req.headers['x-rpc-device_fp'];
    const bodyFp = body && (body.device_fp || body.deviceFp || (bodyDevice && bodyDevice.fp));
    const deviceFp = String(headerFp || bodyFp || '').slice(0, 128);
    const bound = Array.isArray(account.boundDevices) ? account.boundDevices : [];
    logger.debug(`[device] uid=${account.id} candidate=${deviceId} fp=${deviceFp ? 'yes' : 'no'}`);
    const existing = bound.find((d) => d.id === deviceId);
    if (existing) {
      existing.fp = existing.fp || deviceFp;
      existing.lastSeen = Date.now();
    } else {
      if (dbCfg.enforce && bound.length > 0) {
        return { error: '该账号已绑定其他设备，请联系管理员', changed: false };
      }
      if (bound.length >= (dbCfg.maxDevices || 5)) {
        return { error: '设备数量已达上限，请联系管理员', changed: false };
      }
      bound.push({ id: deviceId, fp: deviceFp, firstSeen: Date.now(), lastSeen: Date.now() });
    }
    account.boundDevices = bound;
    return { error: null, changed: true };
  }

  async function handleLogin(req, res, body) {
    const ip = clientIp(req);
    const ipLimit = await rateLimit(loginIpLimiter, `ip:${ip}`, loginCfg.perIp);
    if (!ipLimit.allowed) {
      return sendJson(res, 200, loginFailure('尝试过于频繁，请稍后再试'));
    }
    const username = asString(body && body.account);
    const password = asString(body && body.password);
    const isCrypto = !!(body && body.is_crypto);
    if (!username || !password) {
      return sendJson(res, 200, loginFailure(MESSAGES.passwordError));
    }
    const accountLimit = await rateLimit(loginAccountLimiter, `account:${username}`, loginCfg.perAccount);
    if (!accountLimit.allowed) {
      return sendJson(res, 200, loginFailure('该账号尝试过于频繁，请稍后再试'));
    }

    const decrypted = decryptPassword(password, isCrypto, keys.signingKey, keys.signingPrivateKey);
    if (!decrypted) {
      return sendJson(res, 200, loginFailure(MESSAGES.passwordError));
    }
    let account = await store.getAccountByName(username);

    if (config.account.maxPlayer >= 0 && state.onlineCount >= config.account.maxPlayer) {
      return sendJson(res, 200, loginFailure(MESSAGES.serverFull));
    }

    if (!account) {
      if (!config.account.autoCreate) {
        return sendJson(res, 200, loginFailure(MESSAGES.usernameError));
      }
      if (decrypted.length < 8) {
        return sendJson(res, 200, loginFailure(MESSAGES.passwordLength));
      }
      account = await store.createAccount({
        username,
        passwordHash: await hashPasswordAsync(decrypted),
      });
    }

    if (account.banUntil && account.banUntil > Date.now()) {
      return sendJson(res, 200, loginFailure(`账号已被封禁（${account.banReason || '违规'}）`));
    }
    if (account.lockUntil && account.lockUntil > Date.now()) {
      return sendJson(res, 200, loginFailure(`账号已锁定，请约 ${minutesLeft(account.lockUntil)} 分钟后重试`));
    }
    if (account.lockUntil && account.lockUntil <= Date.now()) {
      account.lockUntil = 0;
      account.lockLevel = 0;
      account.failedLoginCount = 0;
    }

    if (!account.passwordHash) {
      return sendJson(res, 200, loginFailure(MESSAGES.passwordStorage));
    }

    let ok;
    let usedLoginCode = false;
    try {
      ok = await verifyPasswordAsync(decrypted, account.passwordHash);
    } catch (e) {
      console.error('[login] password verify error:', e.message);
      return sendJson(res, 200, loginFailure(MESSAGES.passwordStorage));
    }
    if (!ok) {
      try {
        const codeResult = await store.consumeLoginCode(username, decrypted);
        if (codeResult.ok) {
          ok = true;
          usedLoginCode = true;
        }
      } catch (e) {
        console.error('[login] login code verify error:', e.message);
      }
    }
    if (!ok) {
      account.failedLoginCount = (account.failedLoginCount || 0) + 1;
      const threshold = (config.lockout && config.lockout.threshold) || 5;
      if (account.failedLoginCount >= threshold) {
        account.lockLevel = (account.lockLevel || 0) + 1;
        account.lockUntil = Date.now() + lockoutDuration(account.lockLevel);
        account.failedLoginCount = 0;
        await store.updateAccount(account);
        await audit('account_locked', { reason: '登录失败次数过多' }, req, account.id);
        return sendJson(
          res,
          200,
          loginFailure(`密码错误次数过多，账号已锁定，请约 ${minutesLeft(account.lockUntil)} 分钟后重试`)
        );
      }
      await store.updateAccount(account);
      return sendJson(res, 200, loginFailure(MESSAGES.passwordError));
    }

    // Device binding: headers and/or body.device, applied on login/verify/combo.
    const deviceResult = applyDeviceBinding(account, req, body);
    if (deviceResult.error) {
      return sendJson(res, 200, loginFailure(deviceResult.error));
    }

    const sessionKey = randomHex(32);
    account.failedLoginCount = 0;
    account.lockLevel = 0;
    account.lockUntil = 0;
    account.sessionKey = hashToken(sessionKey);
    account.sessionKeyExpiresAt =
      Date.now() + ((config.playerSession && config.playerSession.ttlMs) || 604800000);
    await store.updateAccount(account);
    if (usedLoginCode) {
      await audit('login_code_used', { username }, req, account.id);
    }
    logger.info(`[login] ${username} (uid=${account.id}) logged in`);
    return sendJson(res, 200, loginSuccess(account, sessionKey));
  }

  async function handleVerify(req, res, body) {
    const ip = clientIp(req);
    const ipLimit = await rateLimit(loginIpLimiter, `verify-ip:${ip}`, loginCfg.perIp);
    if (!ipLimit.allowed) {
      return sendJson(res, 200, loginFailure('尝试过于频繁，请稍后再试'));
    }
    const uid = asUidString(body && body.uid);
    const token = asString(body && body.token);
    const account = uid ? await store.getAccountById(uid) : null;
    if (!account || !verifyToken(token, account.sessionKey)) {
      return sendJson(res, 200, loginFailure(MESSAGES.accountCache));
    }
    if (account.banUntil && account.banUntil > Date.now()) {
      return sendJson(res, 200, loginFailure(`账号已被封禁（${account.banReason || '违规'}）`));
    }
    if (account.sessionKeyExpiresAt && account.sessionKeyExpiresAt <= Date.now()) {
      account.sessionKey = null;
      account.sessionKeyExpiresAt = 0;
      await store.updateAccount(account);
      return sendJson(res, 200, loginFailure('会话已过期，请重新登录'));
    }
    const deviceResult = applyDeviceBinding(account, req, body);
    if (deviceResult.error) {
      return sendJson(res, 200, loginFailure(deviceResult.error));
    }
    if (deviceResult.changed) {
      await store.updateAccount(account);
    }
    return sendJson(res, 200, loginSuccess(account, token));
  }

  async function handleCombo(req, res, body) {
    const ip = clientIp(req);
    const ipLimit = await rateLimit(loginIpLimiter, `combo-ip:${ip}`, loginCfg.perIp);
    if (!ipLimit.allowed) {
      return sendJson(res, 200, comboFailure('尝试过于频繁，请稍后再试'));
    }
    // Note: old SDK server does not validate `sign`; we intentionally match that behavior.
    let loginData = null;
    if (body && typeof body.data === 'string') {
      try {
        const parsed = JSON.parse(body.data);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) loginData = parsed;
      } catch (e) {
        loginData = null;
      }
    }
    const uid = loginData ? asUidString(loginData.uid) : '';
    const token = loginData ? asString(loginData.token) : '';
    const account = uid ? await store.getAccountById(uid) : null;
    if (!account || !verifyToken(token, account.sessionKey)) {
      return sendJson(res, 200, comboFailure(MESSAGES.sessionKey));
    }
    if (account.banUntil && account.banUntil > Date.now()) {
      return sendJson(res, 200, comboFailure(`账号已被封禁（${account.banReason || '违规'}）`));
    }
    if (account.sessionKeyExpiresAt && account.sessionKeyExpiresAt <= Date.now()) {
      account.sessionKey = null;
      account.sessionKeyExpiresAt = 0;
      await store.updateAccount(account);
      return sendJson(res, 200, comboFailure('会话已过期，请重新登录'));
    }
    const deviceResult = applyDeviceBinding(account, req, body);
    if (deviceResult.error) {
      return sendJson(res, 200, comboFailure(deviceResult.error));
    }
    if (deviceResult.changed) {
      await store.updateAccount(account);
    }
    const comboToken = randomHex(32);
    account.token = hashToken(comboToken);
    await store.updateAccount(account);
    logger.info(`[combo] uid=${account.id} exchanged combo token`);
    return sendJson(res, 200, comboSuccess(account, comboToken));
  }

  async function handleRegister(req, res, body) {
    const ip = clientIp(req);
    if (!regCfg.enabled) {
      return sendJson(res, 403, { retcode: 1, message: '注册已关闭' });
    }
    const allowedHosts = (config.web && config.web.allowedHosts) || [];
    const host = (req.headers && req.headers.host) || '';
    if (allowedHosts.length > 0 && !allowedHosts.some((h) => host === h || host.endsWith('.' + h))) {
      return sendJson(res, 403, { retcode: 1, message: '请求来源不被允许' });
    }
    const ipLimit = await rateLimit(
      registrationLimiter,
      `ip:${ip}`,
      regCfg.limits && regCfg.limits.perIp
    );
    if (!ipLimit.allowed) {
      return sendJson(res, 200, { retcode: 1, message: '注册过于频繁，请稍后再试', retryAfter: ipLimit.retryAfter });
    }
    const globalLimit = await rateLimit(
      globalRegistrationLimiter,
      'global',
      regCfg.limits && regCfg.limits.global
    );
    if (!globalLimit.allowed) {
      return sendJson(res, 200, { retcode: 1, message: '当前注册人数过多，请稍后再试', retryAfter: globalLimit.retryAfter });
    }
    if (body && body.website) {
      return sendJson(res, 200, { retcode: 1, message: '注册失败' });
    }
    const turnstileCfg = (config && config.turnstile) || {};
    if (turnstileCfg.enabled) {
      const turnstileResult = await verifyTurnstile(
        body && (body.cf_turnstile_response || body.turnstile),
        ip,
        config
      );
      if (!turnstileResult.ok) {
        return sendJson(res, 200, { retcode: 1, message: '人机验证未通过，请重试' });
      }
    }
    if (regCfg.requireToken !== false && !(await consumeRegToken(asString(body && body.token), ip))) {
      return sendJson(res, 200, { retcode: 1, message: '页面已过期，请刷新后重试' });
    }

    const username = body && typeof body.username === 'string' ? body.username.trim() : '';
    const password = body && typeof body.password === 'string' ? body.password : '';
    const email = body && typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!username || !password) {
      return sendJson(res, 200, { retcode: 1, message: '用户名和密码不能为空' });
    }
    const userMin = regCfg.usernameMinLength || 3;
    const userMax = regCfg.usernameMaxLength || 32;
    const userRe = new RegExp(`^[\\p{L}\\p{N}_-]{${userMin},${userMax}}$`, 'u');
    if (!userRe.test(username)) {
      return sendJson(res, 200, { retcode: 1, message: `用户名需为 ${userMin}-${userMax} 位字母/数字/下划线/中划线` });
    }
    const pwMin = regCfg.passwordMinLength || 8;
    const pwMax = regCfg.passwordMaxLength || 64;
    if (
      password.length < pwMin ||
      password.length > pwMax ||
      !/\p{L}/u.test(password) ||
      !/\p{N}/u.test(password)
    ) {
      return sendJson(res, 200, { retcode: 1, message: `密码需 ${pwMin}-${pwMax} 位且同时包含字母和数字` });
    }
    const requireEmail = regCfg.requireEmail || regCfg.mode === 'invite';
    if (requireEmail && !email) {
      return sendJson(res, 200, { retcode: 1, message: '注册需要绑定邮箱' });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return sendJson(res, 200, { retcode: 1, message: '邮箱格式不正确' });
    }
    if (email && (await store.getAccountByEmail(email))) {
      return sendJson(res, 200, { retcode: 1, message: '该邮箱已被使用' });
    }
    if (await store.getAccountByName(username)) {
      return sendJson(res, 200, { retcode: 1, message: '用户名已存在' });
    }
    const requireInvite = regCfg.requireInviteCode || regCfg.mode === 'invite';
    const inviteCode = body && typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';
    const emailCode = body && typeof body.emailCode === 'string' ? body.emailCode.trim() : '';
    let invite = null;
    if (requireInvite) {
      invite = await validateInviteCode(inviteCode);
      if (!invite) {
        return sendJson(res, 200, { retcode: 1, message: '邀请码无效或已被使用' });
      }
    }
    if (requireEmail) {
      const codeCheck = await checkEmailCode(email, emailCode, 'register');
      if (!codeCheck.ok) {
        return sendJson(res, 200, { retcode: 1, message: '邮箱验证码错误或已过期' });
      }
    }
    let uid;
    try {
      uid = await allocateUid({ accountStore: store, gameDb });
    } catch (e) {
      console.error('[register] uid allocation failed:', e.message);
      return sendJson(res, 200, { retcode: 1, message: '暂时无法分配 UID，请重试' });
    }
    try {
      await gameDb.reservePlayerUid(uid);
    } catch (e) {
      console.error('[register] t_player_uid reservation failed:', e.message);
      return sendJson(res, 200, { retcode: 1, message: '游戏端 UID 预留失败，请稍后重试' });
    }
    let account;
    try {
      account = await store.createAccount({
        id: uid,
        username,
        passwordHash: await hashPasswordAsync(password),
        email,
      });
    } catch (e) {
      console.error('[register] account creation failed:', e.message);
      await gameDb.deleteReservation(uid).catch(() => {});
      return sendJson(res, 200, { retcode: 1, message: '账号创建失败，请重试' });
    }
    logger.info(`[register] created account ${username} (uid=${account.id})`);
    await audit('register', { username }, req, account.id);
    if (invite) {
      let used = false;
      let consumeError = false;
      try {
        used = await store.markInviteUsed(invite.codeHash, account.id);
      } catch (e) {
        consumeError = true;
        logger.error(`[register] invite consumption failed for uid=${account.id}:`, e.message);
      }
      if (consumeError) {
        // A thrown error may mean the invite was consumed but the result was
        // lost. Roll back to guarantee invite mode never creates a free
        // account, and tell the player to retry.
        await store.removeAccount(account.id).catch(() => {});
        await gameDb.deleteReservation(uid).catch(() => {});
        await audit('invite_consume_error', { invite: String(invite.codeHash).slice(0, 12) }, req, account.id);
        return sendJson(res, 200, { retcode: 1, message: '邀请码核销失败，请稍后重试' });
      }
      if (!used) {
        // Lost the invite race: roll the account back instead of letting an
        // exhausted/reused invite create a free account.
        await store.removeAccount(account.id).catch(() => {});
        await gameDb.deleteReservation(uid).catch(() => {});
        await audit('invite_race_rejected', { invite: String(invite.codeHash).slice(0, 12) }, req, account.id);
        return sendJson(res, 200, { retcode: 1, message: '邀请码无效或已被使用' });
      }
      await audit('invite_used', { invite: String(invite.codeHash).slice(0, 12), ok: true }, req, account.id);
    }
    if (requireEmail) {
      await store.deleteEmailVerification(email).catch(() => {});
      await audit('email_verified', { email }, req, account.id);
    }
    return sendJson(res, 200, { retcode: 0, message: 'OK', data: { uid: account.id } });
  }

  async function handleWebLogin(req, res, body) {
    const ip = clientIp(req);
    const ipLimit = await rateLimit(loginIpLimiter, `web-ip:${ip}`, loginCfg.perIp);
    if (!ipLimit.allowed) {
      return sendJson(res, 200, { retcode: 1, message: '尝试过于频繁，请稍后再试' });
    }
    const username = asString(body && body.username);
    const password = asString(body && body.password);
    const account = username ? await store.getAccountByName(username) : null;
    if (!account || !account.passwordHash) {
      return sendJson(res, 200, { retcode: 1, message: MESSAGES.usernameError });
    }
    const accountLimit = await rateLimit(loginAccountLimiter, `web-account:${username}`, loginCfg.perAccount);
    if (!accountLimit.allowed) {
      return sendJson(res, 200, { retcode: 1, message: '该账号尝试过于频繁，请稍后再试' });
    }
    if (account.banUntil && account.banUntil > Date.now()) {
      return sendJson(res, 200, { retcode: 1, message: `账号已被封禁（${account.banReason || '违规'}）` });
    }
    if (account.lockUntil && account.lockUntil > Date.now()) {
      return sendJson(res, 200, { retcode: 1, message: `账号已锁定，请约 ${minutesLeft(account.lockUntil)} 分钟后重试` });
    }
    if (account.lockUntil && account.lockUntil <= Date.now()) {
      account.lockUntil = 0;
      account.lockLevel = 0;
      account.failedLoginCount = 0;
    }
    let ok = false;
    try {
      ok = await verifyPasswordAsync(password, account.passwordHash);
    } catch (e) {
      console.error('[web-login]', e.message);
    }
    if (!ok) {
      account.failedLoginCount = (account.failedLoginCount || 0) + 1;
      const threshold = (config.lockout && config.lockout.threshold) || 5;
      if (account.failedLoginCount >= threshold) {
        account.lockLevel = (account.lockLevel || 0) + 1;
        account.lockUntil = Date.now() + lockoutDuration(account.lockLevel);
        account.failedLoginCount = 0;
        await store.updateAccount(account);
        await audit('account_locked', { reason: '网页登录失败次数过多' }, req, account.id);
        return sendJson(res, 200, {
          retcode: 1,
          message: `密码错误次数过多，账号已锁定，请约 ${minutesLeft(account.lockUntil)} 分钟后重试`,
        });
      }
      await store.updateAccount(account);
      return sendJson(res, 200, { retcode: 1, message: MESSAGES.passwordError });
    }
    account.failedLoginCount = 0;
    account.lockLevel = 0;
    account.lockUntil = 0;
    await store.updateAccount(account);
    return sendJson(res, 200, { retcode: 0, message: 'OK', data: { uid: account.id } });
  }

  async function handleChangePassword(req, res, body) {
    const ip = clientIp(req);
    const ipLimit = await rateLimit(changePasswordLimiter, `ip:${ip}`, { count: 5, windowSeconds: 3600 });
    if (!ipLimit.allowed) {
      return sendJson(res, 200, { retcode: 1, message: '操作过于频繁，请稍后再试' });
    }
    const username = asString(body && body.username);
    const oldPassword = asString(body && body.oldPassword);
    const newPassword = asString(body && body.newPassword);
    const account = username ? await store.getAccountByName(username) : null;
    if (!account || !account.passwordHash) {
      return sendJson(res, 200, { retcode: 1, message: MESSAGES.passwordError });
    }
    if (
      !newPassword ||
      newPassword.length < (regCfg.passwordMinLength || 8) ||
      newPassword.length > (regCfg.passwordMaxLength || 64) ||
      !/\p{L}/u.test(newPassword) ||
      !/\p{N}/u.test(newPassword)
    ) {
      return sendJson(res, 200, { retcode: 1, message: '密码需包含字母和数字且长度符合要求' });
    }
    let ok = false;
    try {
      ok = await verifyPasswordAsync(oldPassword || '', account.passwordHash);
    } catch (e) {
      console.error('[change-password]', e.message);
    }
    if (!ok) {
      return sendJson(res, 200, { retcode: 1, message: MESSAGES.passwordError });
    }
    account.passwordHash = await hashPasswordAsync(newPassword);
    await store.updateAccount(account);
    await audit('change_password', { username }, req, account.id);
    return sendJson(res, 200, { retcode: 0, message: 'OK' });
  }

  async function handleRegionList(req, res) {
    if (!regionListCache) {
      const regions = (config.dispatch.regions || []).map((region) => ({
        name: region.Name,
        title: region.Title,
        type: region.type || 'DEV_PUBLIC',
        dispatchUrl: region.DispatchUrl,
      }));
      const customConfigEncrypted = xorBytes(Buffer.from(CUSTOM_CONFIG, 'utf8'), keys.dispatchKey);
      const payload = buildQueryRegionList(regions, {
        clientSecretKey: keys.dispatchSeed,
        clientCustomConfigEncrypted: customConfigEncrypted,
      });
      regionListCache = payload.toString('base64');
    }
    logger.debug(`[dispatch] client ${req.socket.remoteAddress} requested query_region_list`);
    return sendText(res, 200, regionListCache);
  }

  async function handleStatus(req, res) {
    await ensureMaintenanceLoaded();
    const status = {
      retcode: 0,
      status: {
        playerCount: state.onlineCount,
        maxPlayer: config.account.maxPlayer,
        version: config.gameVersion || '3.2.0',
        maintenance: maintenance.enabled,
      },
    };
    return sendJson(res, 200, status);
  }

  function handleStatic(req, res, fileKey, fallback) {
    const filePath = resolve(config.server.files[fileKey] || '');
    if (fs.existsSync(filePath)) {
      return sendHtml(res, 200, readCachedFile(filePath));
    }
    return sendText(res, 200, fallback);
  }

  function serveUnavailable(req, res) {
    return sendText(
      res,
      200,
      'Authentication is not available with the default authentication method.'
    );
  }

  return async function handler(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const method = req.method.toUpperCase();
    const routeKey = `${method} ${pathname}`;
    const isAdminPanel = pathname.startsWith('/admins');
    if (isAdminPanel) {
      const cfCheck = await cfAccess.check(req);
      if (!cfCheck.ok) {
        logger.warn(
          '[cf-access] denied',
          JSON.stringify({
            path: pathname,
            remote: req.socket && req.socket.remoteAddress,
            reason: cfCheck.reason || 'unknown',
          })
        );
        return sendText(res, 403, 'Access denied');
      }
    }
    if (await maintenanceBlock(req, res, pathname, method)) return;
    const maxBodyBytes = (config.http && config.http.maxBodyBytes) || 65536;
    const turnstileEnabled = !!(config.turnstile && config.turnstile.enabled);

    const registrationEnabled = !!(config.web && config.web.registration && config.web.registration.enabled);
    const registrationPath = (config.web && config.web.registration && config.web.registration.path) || '/register';

    if (pathname === '/' && method === 'GET') {
      return handleStatic(req, res, 'indexFile', '<h1>WDGenKit SDK Server</h1>');
    }
    if (pathname.startsWith('/assets/') && method === 'GET') {
      const assetMatch = /^\/assets\/([A-Za-z0-9._-]+)$/.exec(pathname);
      if (!assetMatch) return sendText(res, 404, 'not found');
      const name = assetMatch[1];
      const filePath = path.join(resolve('.'), 'assets', name);
      if (!fs.existsSync(filePath)) {
        return sendText(res, 404, 'not found');
      }
      const types = {
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png',
        '.webp': 'image/webp',
        '.svg': 'image/svg+xml',
        '.ico': 'image/x-icon',
      };
      const data = readCachedFile(filePath);
      res.writeHead(200, {
        'Content-Type': types[path.extname(name).toLowerCase()] || 'application/octet-stream',
        'Content-Length': data.length,
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end(data);
    }
    if ((pathname === '/admin' || pathname === '/admin/login' || pathname === '/admin/pair') && method === 'GET') {
      res.writeHead(301, { Location: pathname.replace(/^\/admin/, '/admins'), 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (registrationEnabled && method === 'GET' && pathname === registrationPath) {
      const token = await issueRegToken(clientIp(req));
      return sendHtml(res, 200, registrationPage(token, config));
    }
    if (pathname === '/query_region_list' && method === 'GET') {
      return handleRegionList(req, res);
    }
    if (pathname === '/hk4e_global/mdk/shield/api/login' && method === 'POST') {
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, loginFailure('invalid request body'));
      }
      return handleLogin(req, res, body);
    }
    if (pathname === '/hk4e_global/mdk/shield/api/verify' && method === 'POST') {
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, loginFailure('invalid request body'));
      }
      return handleVerify(req, res, body);
    }
    if (pathname === '/hk4e_global/combo/granter/login/v2/login' && method === 'POST') {
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, comboFailure('invalid request body'));
      }
      return handleCombo(req, res, body);
    }
    if (pathname === '/status/server' && method === 'GET') {
      return handleStatus(req, res);
    }
    // Player web account center.
    if (pathname === '/account/login' && method === 'GET') {
      return sendHtml(res, 200, accountLoginPage(config));
    }
    if (pathname === '/account' && method === 'GET') {
      return sendHtml(res, 200, accountDashboardPage(config));
    }
    if (pathname === '/account/forgot-password' && method === 'GET') {
      return sendHtml(res, 200, forgotPasswordPage(config));
    }
    if (pathname === '/account/reset-password' && method === 'GET') {
      const resetToken = String(url.searchParams.get('token') || '');
      const safeToken = /^[a-f0-9]{64}$/i.test(resetToken) ? resetToken : '';
      return sendHtml(res, 200, resetPasswordPage(safeToken));
    }

    if (pathname === '/account/auth/login' && method === 'POST') {
      const ip = clientIp(req);
      const ipLimit = await rateLimit(loginIpLimiter, `web-ip:${ip}`, loginCfg.perIp);
      if (!ipLimit.allowed) {
        return sendJson(res, 429, { retcode: 1, message: '尝试过于频繁，请稍后再试' });
      }
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      if (turnstileEnabled) logger.debug(`[account-login] attempt ip=${ip}`);
      if (turnstileEnabled) {
        const ts = await verifyTurnstile(
          body && (body.cf_turnstile_response || body.turnstile),
          ip,
          config
        );
        if (!ts.ok) {
          return sendJson(res, 400, { retcode: 1, message: '人机验证未通过，请重试' });
        }
      }
      const username = asString(body && body.username);
      const password = asString(body && body.password);
      const accountLimit = await rateLimit(loginAccountLimiter, `web-account:${username}`, loginCfg.perAccount);
      if (!accountLimit.allowed) {
        return sendJson(res, 429, { retcode: 1, message: '该账号尝试过于频繁，请稍后再试' });
      }
      let account = username ? await store.getAccountByName(username) : null;
      if (!account) {
        return sendJson(res, 401, { retcode: 1, message: MESSAGES.usernameError });
      }
      if (account.banUntil && account.banUntil > Date.now()) {
        return sendJson(res, 401, { retcode: 1, message: `账号已被封禁（${account.banReason || '违规'}）` });
      }
      if (account.lockUntil && account.lockUntil > Date.now()) {
        return sendJson(res, 401, { retcode: 1, message: `账号已锁定，请约 ${minutesLeft(account.lockUntil)} 分钟后重试` });
      }
      if (account.lockUntil && account.lockUntil <= Date.now()) {
        account.lockUntil = 0;
        account.lockLevel = 0;
        account.failedLoginCount = 0;
      }
      if (!(await passwordMatches(password, account.passwordHash))) {
        account.failedLoginCount = (account.failedLoginCount || 0) + 1;
        const threshold = (config.lockout && config.lockout.threshold) || 5;
        if (account.failedLoginCount >= threshold) {
          account.lockLevel = (account.lockLevel || 0) + 1;
          account.lockUntil = Date.now() + lockoutDuration(account.lockLevel);
          account.failedLoginCount = 0;
          await store.updateAccount(account);
          await audit('account_locked', { reason: '账号中心登录失败次数过多' }, req, account.id);
          return sendJson(res, 401, {
            retcode: 1,
            message: `密码错误次数过多，账号已锁定，请约 ${minutesLeft(account.lockUntil)} 分钟后重试`,
          });
        }
        await store.updateAccount(account);
        return sendJson(res, 401, { retcode: 1, message: MESSAGES.passwordError });
      }
      account.failedLoginCount = 0;
      account.lockLevel = 0;
      account.lockUntil = 0;
      await store.updateAccount(account);
      const webToken = randomHex(32);
      await store.createWebSession({
        token: webToken,
        uid: account.id,
        expiresAt: Date.now() + ((config.webAccount && config.webAccount.sessionTtlMs) || 86400000),
      });
      await audit('account_center_login', { username: account.username }, req, account.id);
      return sendJson(res, 200, { retcode: 0, data: { token: webToken, uid: account.id } });
    }

    if (pathname === '/account/auth/logout' && method === 'POST') {
      const session = await requireWebSession(req, res);
      if (!session) return;
      await store.deleteWebSession(session.token);
      return sendJson(res, 200, { retcode: 0, message: 'OK' });
    }

    if (pathname === '/account/me' && method === 'GET') {
      const session = await requireWebSession(req, res);
      if (!session) return;
      const account = session.account;
      return sendJson(res, 200, {
        retcode: 0,
        data: {
          account: {
            uid: account.id,
            username: account.username,
            email: account.email || '',
            boundDevices: account.boundDevices || [],
          },
        },
      });
    }

    if (pathname === '/account/change-password' && method === 'POST') {
      const session = await requireWebSession(req, res);
      if (!session) return;
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      if (!(await checkTurnstileOrRespond(req, res, body, clientIp(req)))) return;
      const account = session.account;
      const oldPassword = asString(body && body.oldPassword);
      const newPassword = asString(body && body.newPassword);
      const emailCode = body && typeof body.emailCode === 'string' ? body.emailCode.trim() : '';
      if (!(await passwordMatches(oldPassword, account.passwordHash))) {
        return sendJson(res, 401, { retcode: 1, message: MESSAGES.passwordError });
      }
      if (
        !newPassword ||
        newPassword.length < (regCfg.passwordMinLength || 8) ||
        newPassword.length > (regCfg.passwordMaxLength || 64) ||
        !/\p{L}/u.test(newPassword) ||
        !/\p{N}/u.test(newPassword)
      ) {
        return sendJson(res, 400, { retcode: 1, message: '密码需包含字母和数字且长度符合要求' });
      }
      if (!account.email) {
        return sendJson(res, 400, { retcode: 1, message: '请先在账号中心绑定邮箱' });
      }
      const codeCheck = await checkEmailCode(account.email, emailCode, 'change_password');
      if (!codeCheck.ok) {
        return sendJson(res, 400, { retcode: 1, message: '邮箱验证码错误或已过期' });
      }
      account.passwordHash = await hashPasswordAsync(newPassword);
      account.sessionKey = null;
      account.token = null;
      account.sessionKeyExpiresAt = 0;
      await store.updateAccount(account);
      await store.deleteEmailVerification(account.email).catch(() => {});
      await audit('account_center_change_password', {}, req, account.id);
      return sendJson(res, 200, { retcode: 0, message: '密码已修改，游戏端需重新登录' });
    }

    if (pathname === '/account/bind-email' && method === 'POST') {
      const session = await requireWebSession(req, res);
      if (!session) return;
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      if (!(await checkTurnstileOrRespond(req, res, body, clientIp(req)))) return;
      const account = session.account;
      const email = body && typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const emailCode = body && typeof body.emailCode === 'string' ? body.emailCode.trim() : '';
      if (!(await passwordMatches(asString(body && body.password), account.passwordHash))) {
        return sendJson(res, 401, { retcode: 1, message: MESSAGES.passwordError });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendJson(res, 400, { retcode: 1, message: '邮箱格式不正确' });
      }
      const codeCheck = await checkEmailCode(email, emailCode, 'bind_email');
      if (!codeCheck.ok) {
        return sendJson(res, 400, { retcode: 1, message: '邮箱验证码错误或已过期' });
      }
      const other = await store.getAccountByEmail(email);
      if (other && other.id !== account.id) {
        return sendJson(res, 409, { retcode: 1, message: '该邮箱已被使用' });
      }
      account.email = email;
      await store.updateAccount(account);
      await store.deleteEmailVerification(email).catch(() => {});
      await audit('account_center_bind_email', { email }, req, account.id);
      return sendJson(res, 200, { retcode: 0, message: '邮箱绑定成功' });
    }

    if (pathname === '/account/unbind-device' && method === 'POST') {
      const session = await requireWebSession(req, res);
      if (!session) return;
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      if (!(await checkTurnstileOrRespond(req, res, body, clientIp(req)))) return;
      const account = session.account;
      if (!(await passwordMatches(asString(body && body.password), account.passwordHash))) {
        return sendJson(res, 401, { retcode: 1, message: MESSAGES.passwordError });
      }
      const emailCode = body && typeof body.emailCode === 'string' ? body.emailCode.trim() : '';
      if (!account.email) {
        return sendJson(res, 400, { retcode: 1, message: '请先在账号中心绑定邮箱' });
      }
      const codeCheck = await checkEmailCode(account.email, emailCode, 'unbind_device');
      if (!codeCheck.ok) {
        return sendJson(res, 400, { retcode: 1, message: '邮箱验证码错误或已过期' });
      }
      const deviceId = asString(body && body.deviceId).slice(0, 128);
      account.boundDevices = (account.boundDevices || []).filter((d) => d.id !== deviceId);
      await store.updateAccount(account);
      await store.deleteEmailVerification(account.email).catch(() => {});
      await audit('account_center_unbind_device', { deviceId }, req, account.id);
      return sendJson(res, 200, { retcode: 0, message: '设备已解绑' });
    }

    if (pathname === '/account/login-code' && method === 'POST') {
      const session = await requireWebSession(req, res);
      if (!session) return;
      const lcCfg = (config.web && config.web.loginCode) || {};
      if (lcCfg.enabled === false) {
        return sendJson(res, 403, { retcode: 1, message: '登录码功能未开启' });
      }
      let body = {};
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      if (!(await checkTurnstileOrRespond(req, res, body, clientIp(req)))) return;
      const ip = clientIp(req);
      const ipLimit = await rateLimit(
        loginCodeIpLimiter,
        `ip:${ip}`,
        lcCfg.perIp || { count: 20, windowSeconds: 3600 }
      );
      if (!ipLimit.allowed) {
        return sendJson(res, 429, { retcode: 1, message: '请求过于频繁，请稍后再试' });
      }
      const accountLimit = await rateLimit(
        loginCodeLimiter,
        `account:${session.account.username}`,
        lcCfg.perAccount || { count: 10, windowSeconds: 3600 }
      );
      if (!accountLimit.allowed) {
        return sendJson(res, 429, { retcode: 1, message: '该账号请求过于频繁，请稍后再试' });
      }
      const generated = await generateLoginCode(session.account);
      const code = generated.code;
      const ttlMs = generated.ttlMs;
      await audit('login_code_generate', { expiresInMs: ttlMs }, req, session.account.id);
      return sendJson(res, 200, { retcode: 0, data: { code, expiresInMs: ttlMs } });
    }

    if (pathname === '/account/login-code' && method === 'DELETE') {
      const session = await requireWebSession(req, res);
      if (!session) return;
      let body = {};
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      if (!(await checkTurnstileOrRespond(req, res, body, clientIp(req)))) return;
      await store.deleteLoginCode(session.account.username);
      await audit('login_code_revoke', {}, req, session.account.id);
      return sendJson(res, 200, { retcode: 0, message: '登录码已作废' });
    }

    // Password recovery.
    if (pathname === '/authentication/forgot-password' && method === 'POST') {
      const ip = clientIp(req);
      const forgotLimit = await rateLimit(forgotLimiter, `ip:${ip}`, { count: 5, windowSeconds: 3600 });
      if (!forgotLimit.allowed) {
        return sendJson(res, 429, { retcode: 1, message: '请求过于频繁，请稍后再试' });
      }
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      if (turnstileEnabled) {
        const ts = await verifyTurnstile(
          body && (body.cf_turnstile_response || body.turnstile),
          ip,
          config
        );
        if (!ts.ok) {
          return sendJson(res, 400, { retcode: 1, message: '人机验证未通过，请重试' });
        }
      }
      const email = body && typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const account = email ? await store.getAccountByEmail(email) : null;
      if (account) {
        const token = randomHex(32);
        await store.createPasswordReset({
          tokenHash: hashToken(token),
          uid: account.id,
          expiresAt: Date.now() + 30 * 60 * 1000,
        });
        // Never build the reset URL from the client-supplied Host header:
        // it would let anyone who can trigger a reset mail poison the link.
        const host =
          normalizePublicHost(config.server && config.server.accessAddress) ||
          normalizePublicHost(config.turnstile && config.turnstile.hostname) ||
          'localhost';
        const resetUrl = `https://${host}/account/reset-password?token=${token}`;
        try {
          await sendPasswordResetEmail({ config, to: email, resetUrl });
        } catch (e) {
          console.error('[forgot-password] email send failed:', e.message);
        }
      }
      return sendJson(res, 200, { retcode: 0, message: '如果邮箱存在，重置链接已发送' });
    }

    if (pathname === '/authentication/reset-password' && method === 'POST') {
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      const token = asString(body && body.token);
      const password = asString(body && body.password);
      if (
        !password ||
        password.length < (regCfg.passwordMinLength || 8) ||
        password.length > (regCfg.passwordMaxLength || 64) ||
        !/\p{L}/u.test(password) ||
        !/\p{N}/u.test(password)
      ) {
        return sendJson(res, 400, { retcode: 1, message: '密码需包含字母和数字且长度符合要求' });
      }
      const tokenHash = token ? hashToken(token) : '';
      const reset =
        tokenHash && typeof store.consumePasswordReset === 'function'
          ? await store.consumePasswordReset(tokenHash)
          : tokenHash
            ? await store.getPasswordReset(tokenHash)
            : null;
      if (!reset) {
        return sendJson(res, 400, { retcode: 1, message: '重置链接无效或已过期' });
      }
      const account = await store.getAccountById(reset.uid);
      if (!account) {
        return sendJson(res, 400, { retcode: 1, message: '账号不存在' });
      }
      account.passwordHash = await hashPasswordAsync(password);
      account.sessionKey = null;
      account.token = null;
      account.sessionKeyExpiresAt = 0;
      await store.updateAccount(account);
      if (typeof store.consumePasswordReset !== 'function') {
        await store.deletePasswordReset(tokenHash);
      }
      await audit('password_reset', {}, req, account.id);
      return sendJson(res, 200, { retcode: 0, message: '密码已重置，请重新登录' });
    }

    // Admin pages.
    if (pathname === '/admins/login' && method === 'GET') {
      return sendHtml(res, 200, loginPage(config));
    }
    if (pathname === '/admins/pair' && method === 'GET') {
      return sendHtml(res, 200, pairPage(config));
    }
    if (pathname === '/admins' && method === 'GET') {
      return sendHtml(res, 200, dashboardPage());
    }
    if ((pathname === '/admins/gm' || pathname === '/admins/gm/') && method === 'GET') {
      const gmHtmlPath = path.join(resolve('.'), 'gm', 'index.html');
      const html = fs.existsSync(gmHtmlPath)
        ? readCachedFile(gmHtmlPath)
        : Buffer.from('<h1>GM 页面缺失</h1>');
      return sendHtml(res, 200, html);
    }
    if (pathname.startsWith('/admins/gm/api/')) {
      const admin = await requireAdmin(req, res, ['admin', 'superadmin']);
      if (!admin) return;
      const gmUrl = new URL(pathname.replace(/^\/admins\/gm/, ''), 'http://localhost');
      return gmHandler.handleApi(req, res, gmUrl);
    }

    // Admin auth.
    if (pathname === '/admins/auth/pair' && method === 'POST') {
      const ip = clientIp(req);
      const pairLimit = await rateLimit(adminPairLimiter, `ip:${ip}`, { count: 5, windowSeconds: 3600 });
      if (!pairLimit.allowed) {
        return sendJson(res, 429, { retcode: 1, message: '申请过于频繁，请稍后再试' });
      }
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      if (turnstileEnabled) {
        const ts = await verifyTurnstile(
          body && (body.cf_turnstile_response || body.turnstile),
          ip,
          config
        );
        if (!ts.ok) {
          return sendJson(res, 400, { retcode: 1, message: '人机验证未通过，请重试' });
        }
      }
      const username = body && typeof body.username === 'string' ? body.username.trim() : '';
      const password = body && typeof body.password === 'string' ? body.password : '';
      const userRe = /^[\p{L}\p{N}_-]{3,32}$/u;
      if (!userRe.test(username)) {
        return sendJson(res, 400, { retcode: 1, message: '用户名格式不正确' });
      }
      if (
        !password ||
        password.length < 8 ||
        password.length > 64 ||
        !/\p{L}/u.test(password) ||
        !/\p{N}/u.test(password)
      ) {
        return sendJson(res, 400, { retcode: 1, message: '密码需 8-64 位且包含字母和数字' });
      }
      if (await store.getAdminByName(username)) {
        return sendJson(res, 409, { retcode: 1, message: '管理员已存在' });
      }
      const code = crypto.randomBytes(4).toString('hex').toUpperCase();
      await store.createAdminPending({
        username,
        passwordHash: await hashPasswordAsync(password),
        role: 'admin',
        code,
        expiresAt: Date.now() + (config.admin && config.admin.pairTtlMs) || 900000,
      });
      return sendJson(res, 200, { retcode: 0, data: { code } });
    }

    if (pathname === '/admins/auth/login' && method === 'POST') {
      const ip = clientIp(req);
      const loginLimit = await rateLimit(adminLoginLimiter, `ip:${ip}`, { count: 10, windowSeconds: 600 });
      if (!loginLimit.allowed) {
        return sendJson(res, 429, { retcode: 1, message: '尝试过于频繁，请稍后再试' });
      }
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      if (turnstileEnabled) logger.debug(`[admin-login] attempt ip=${ip}`);
      let cfGateOk = false;
      try {
        const cfGate = await cfAccess.check(req);
        cfGateOk = cfGate.ok;
      } catch (e) {
        cfGateOk = false;
      }
      if (turnstileEnabled) {
        const ts = await verifyTurnstile(
          body && (body.cf_turnstile_response || body.turnstile),
          ip,
          config
        );
        if (!ts.ok && !cfGateOk) {
          return sendJson(res, 400, { retcode: 1, message: '人机验证未通过，请重试' });
        }
      }
      const username = asString(body && body.username);
      const password = asString(body && body.password);
      const admin = username ? await store.getAdminByName(username) : null;
      if (!admin) {
        return sendJson(res, 401, { retcode: 1, message: '用户名或密码错误' });
      }
      if (admin.lockUntil && admin.lockUntil > Date.now()) {
        return sendJson(res, 401, { retcode: 1, message: `管理员已锁定，请约 ${minutesLeft(admin.lockUntil)} 分钟后重试` });
      }
      if (admin.lockUntil && admin.lockUntil <= Date.now()) {
        admin.lockUntil = 0;
        admin.lockLevel = 0;
        admin.failedLoginCount = 0;
      }
      if (!(await passwordMatches(password, admin.passwordHash))) {
        admin.failedLoginCount = (admin.failedLoginCount || 0) + 1;
        const threshold = (config.lockout && config.lockout.threshold) || 5;
        if (admin.failedLoginCount >= threshold) {
          admin.lockLevel = (admin.lockLevel || 0) + 1;
          admin.lockUntil = Date.now() + lockoutDuration(admin.lockLevel);
          admin.failedLoginCount = 0;
          await store.updateAdmin(admin);
          await audit('admin_locked', { username: admin.username }, req, null);
          return sendJson(res, 401, {
            retcode: 1,
            message: `密码错误次数过多，管理员已锁定，请约 ${minutesLeft(admin.lockUntil)} 分钟后重试`,
          });
        }
        await store.updateAdmin(admin);
        return sendJson(res, 401, { retcode: 1, message: '用户名或密码错误' });
      }
      admin.failedLoginCount = 0;
      admin.lockLevel = 0;
      admin.lockUntil = 0;
      await store.updateAdmin(admin);
      const token = randomHex(32);
      await store.createAdminSession({
        token,
        adminUsername: admin.username,
        expiresAt: Date.now() + ((config.admin && config.admin.sessionTtlMs) || 86400000),
      });
      await audit('admin_login', { username: admin.username }, req, null);
      return sendJson(res, 200, {
        retcode: 0,
        data: { token, username: admin.username, role: admin.role },
      });
    }

    if (pathname === '/admins/auth/logout' && method === 'POST') {
      const admin = await requireAdmin(req, res);
      if (!admin) return;
      if (!admin.bootstrap) {
        const auth = req.headers && req.headers.authorization;
        const token = String(auth || '').replace(/^Bearer\s+/i, '').trim();
        if (token) await store.deleteAdminSession(token).catch(() => {});
      }
      return sendJson(res, 200, { retcode: 0, message: 'OK' });
    }

    if (pathname === '/admins/me' && method === 'GET') {
      const admin = await requireAdmin(req, res);
      if (!admin) return;
      const unlimited = admin.role === 'superadmin';
      const limit = unlimited ? -1 : (config.admin && config.admin.inviteDailyLimit) || 10;
      const usedToday = unlimited ? null : await inviteUsageToday(admin.username);
      const remaining = unlimited ? -1 : Math.max(0, limit - usedToday);
      return sendJson(res, 200, {
        retcode: 0,
        data: {
          username: admin.username,
          role: admin.role,
          bootstrap: !!admin.bootstrap,
          inviteLimit: limit,
          inviteUsedToday: usedToday,
          inviteRemainingToday: remaining,
        },
      });
    }

    if (pathname === '/admins/maintenance' && method === 'GET') {
      const admin = await requireAdmin(req, res, ['admin', 'superadmin', 'auditor']);
      if (!admin) return;
      await ensureMaintenanceLoaded();
      return sendJson(res, 200, { retcode: 0, data: { maintenance } });
    }
    if (pathname === '/admins/maintenance' && method === 'POST') {
      const admin = await requireAdmin(req, res, ['admin', 'superadmin']);
      if (!admin) return;
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      const next = { ...maintenance };
      if (typeof body.enabled === 'boolean') next.enabled = body.enabled;
      if (typeof body.message === 'string' && body.message.trim()) {
        next.message = body.message.trim().slice(0, 200);
      }
      if (typeof body.blockGameLogin === 'boolean') next.blockGameLogin = body.blockGameLogin;
      if (typeof body.blockRegister === 'boolean') next.blockRegister = body.blockRegister;
      if (typeof body.blockAccountCenter === 'boolean') next.blockAccountCenter = body.blockAccountCenter;
      maintenance = next;
      try {
        await store.setSetting('maintenance', next);
      } catch (e) {
        console.error('[maintenance] persist failed:', e.message);
      }
      await audit('maintenance_toggle', { enabled: next.enabled, message: next.message }, req, null);
      return sendJson(res, 200, { retcode: 0, data: { maintenance: next } });
    }

    // Admin account management.
    if (pathname === '/admins/accounts' && method === 'GET') {
      const admin = await requireAdmin(req, res, ['admin', 'superadmin', 'auditor']);
      if (!admin) return;
      const search = (url.searchParams.get('search') || '').trim();
      let accounts;
      if (typeof store.searchAccounts === 'function') {
        accounts = await store.searchAccounts(search, 500);
      } else {
        accounts = await store.listAccounts();
        if (search) {
          const needle = search.toLowerCase();
          accounts = accounts.filter(
            (a) =>
              String(a.id).includes(needle) ||
              String(a.username || '').toLowerCase().includes(needle)
          );
        }
        accounts = accounts.slice(0, 500);
      }
      return sendJson(res, 200, { retcode: 0, data: { accounts: accounts.map(sanitizeAccount) } });
    }

    const adminPasswordMatch = /^\/admins\/accounts\/(\d+)\/password$/.exec(pathname);
    if (adminPasswordMatch && method === 'POST') {
      const admin = await requireAdmin(req, res, ['admin', 'superadmin']);
      if (!admin) return;
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      const uid = adminPasswordMatch[1];
      const account = await store.getAccountById(uid);
      if (!account) {
        return sendJson(res, 404, { retcode: 1, message: 'account not found' });
      }
      const password = asString(body && body.password);
      if (
        !password ||
        password.length < (regCfg.passwordMinLength || 8) ||
        password.length > (regCfg.passwordMaxLength || 64) ||
        !/\p{L}/u.test(password) ||
        !/\p{N}/u.test(password)
      ) {
        return sendJson(res, 400, { retcode: 1, message: '密码需包含字母和数字且长度符合要求' });
      }
      account.passwordHash = await hashPasswordAsync(password);
      await store.updateAccount(account);
      await audit('admin_set_password', { admin: admin.username }, req, uid);
      return sendJson(res, 200, { retcode: 0, message: 'OK' });
    }

    const adminBanMatch = /^\/admins\/accounts\/(\d+)\/(ban|unban)$/.exec(pathname);
    if (adminBanMatch && method === 'POST') {
      const admin = await requireAdmin(req, res, ['admin', 'superadmin']);
      if (!admin) return;
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      const uid = adminBanMatch[1];
      const action = adminBanMatch[2];
      const account = await store.getAccountById(uid);
      if (!account) {
        return sendJson(res, 404, { retcode: 1, message: 'account not found' });
      }
      if (action === 'ban') {
        const duration = clampInt(body && body.durationMs, 60000, 31536000000, 3600000);
        account.banUntil = Date.now() + duration;
        account.banReason = asString(body && body.reason).slice(0, 255) || '管理员封禁';
        await gameDb.syncBan({ uid: Number(uid), reason: account.banReason, untilMs: account.banUntil }).catch(() => {});
      } else {
        account.banUntil = 0;
        account.banReason = null;
        account.cheatCount = 0;
        await gameDb.syncUnban(uid).catch(() => {});
      }
      await store.updateAccount(account);
      await audit(`admin_${action}`, { admin: admin.username, reason: account.banReason }, req, uid);
      return sendJson(res, 200, { retcode: 0, message: 'OK' });
    }

    const adminKickMatch = /^\/admins\/accounts\/(\d+)\/kick$/.exec(pathname);
    if (adminKickMatch && method === 'POST') {
      const admin = await requireAdmin(req, res, ['admin', 'superadmin']);
      if (!admin) return;
      const uid = adminKickMatch[1];
      const account = await store.getAccountById(uid);
      if (!account) {
        return sendJson(res, 404, { retcode: 1, message: 'account not found' });
      }
      account.sessionKey = null;
      account.token = null;
      account.sessionKeyExpiresAt = 0;
      await store.updateAccount(account);
      await audit('admin_kick', { admin: admin.username }, req, uid);
      return sendJson(res, 200, { retcode: 0, message: 'OK' });
    }

    const adminUnbindMatch = /^\/admins\/accounts\/(\d+)\/unbind-device$/.exec(pathname);
    if (adminUnbindMatch && method === 'POST') {
      const admin = await requireAdmin(req, res, ['admin', 'superadmin']);
      if (!admin) return;
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      const uid = adminUnbindMatch[1];
      const account = await store.getAccountById(uid);
      if (!account) {
        return sendJson(res, 404, { retcode: 1, message: 'account not found' });
      }
      const deviceId = asString(body && body.deviceId).slice(0, 128);
      account.boundDevices = (account.boundDevices || []).filter((d) => d.id !== deviceId);
      await store.updateAccount(account);
      await audit('admin_unbind_device', { admin: admin.username, deviceId }, req, uid);
      return sendJson(res, 200, { retcode: 0, message: 'OK' });
    }

    const adminAccountMatch = /^\/admins\/accounts\/(\d+)$/.exec(pathname);
    if (adminAccountMatch && (method === 'GET' || method === 'DELETE')) {
      const admin = await requireAdmin(
        req,
        res,
        method === 'GET' ? ['admin', 'superadmin', 'auditor'] : ['admin', 'superadmin']
      );
      if (!admin) return;
      const uid = adminAccountMatch[1];
      const account = await store.getAccountById(uid);
      if (!account) {
        return sendJson(res, 404, { retcode: 1, message: 'account not found' });
      }
      if (method === 'GET') {
        const info = sanitizeAccount(account);
        info.boundDevices = account.boundDevices || [];
        return sendJson(res, 200, { retcode: 0, data: { account: info } });
      }
      await store.removeAccount(uid);
      await gameDb.deleteReservation(uid).catch(() => {});
      if (account.banUntil && account.banUntil > Date.now()) {
        await gameDb.syncUnban(uid).catch(() => {});
      }
      await audit('admin_delete', { admin: admin.username }, req, uid);
      return sendJson(res, 200, { retcode: 0, message: 'OK' });
    }

    // Admin audit log.
    if (pathname === '/admins/audit' && method === 'GET') {
      const admin = await requireAdmin(req, res, ['admin', 'superadmin', 'auditor']);
      if (!admin) return;
      const limit = clampInt(url.searchParams.get('limit'), 1, 500, 100);
      const offset = clampInt(url.searchParams.get('offset'), 0, Number.MAX_SAFE_INTEGER, 0);
      const audit = await store.listAudit({ limit, offset });
      return sendJson(res, 200, { retcode: 0, data: { audit } });
    }

    // Invite code management.
    if (pathname === '/admins/invites' && method === 'GET') {
      const admin = await requireAdmin(req, res, ['admin', 'superadmin', 'auditor']);
      if (!admin) return;
      const invites = await store.listInviteCodes();
      return sendJson(res, 200, {
        retcode: 0,
        data: {
          invites: invites.map((inv) => ({
            id: String(inv.codeHash).slice(0, 12),
            status: inv.status,
            usedCount: inv.usedCount,
            maxUses: inv.maxUses,
            usedBy: inv.usedBy || [],
            expiresAt: inv.expiresAt,
            createdAt: inv.createdAt,
            createdBy: inv.createdBy || '',
            note: inv.note || '',
          })),
        },
      });
    }
    if (pathname === '/admins/invites' && method === 'POST') {
      const admin = await requireAdmin(req, res, ['admin', 'superadmin']);
      if (!admin) return;
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      const count = clampInt(body && body.count, 1, 100, 1);
      const ttlDays = clampInt(body && body.ttlDays, 1, 365, 30);
      const maxUses = clampInt(body && body.maxUses, 1, 100, 1);
      const note = body && typeof body.note === 'string' ? body.note.slice(0, 200) : null;
      if (admin.role !== 'superadmin') {
        const limit = (config.admin && config.admin.inviteDailyLimit) || 10;
        const usedToday = await inviteUsageToday(admin.username);
        const remaining = Math.max(0, limit - usedToday);
        if (count > remaining) {
          return sendJson(res, 403, {
            retcode: 1,
            message: `今日邀请码生成次数已达上限（${limit}），剩余 ${remaining} 次`,
          });
        }
      }
      const codes = await createInviteBatch({
        store,
        config,
        count,
        ttlDays,
        maxUses,
        note,
        createdBy: admin.username,
      });
      await audit('invite_generate', { admin: admin.username, count, ttlDays, maxUses, note }, req, null);
      return sendJson(res, 200, { retcode: 0, data: { codes } });
    }
    if (pathname === '/admins/invites/revoke' && method === 'POST') {
      const admin = await requireAdmin(req, res, ['admin', 'superadmin']);
      if (!admin) return;
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      const code = body && typeof body.code === 'string' ? body.code.trim() : '';
      const id = body && typeof body.id === 'string' ? body.id.trim() : '';
      if (!code && !id) {
        return sendJson(res, 400, { retcode: 1, message: '缺少邀请码' });
      }
      let codeHash = code ? hashToken(code) : null;
      if (!codeHash && id) {
        const invites = await store.listInviteCodes();
        const invite = invites.find((inv) => String(inv.codeHash).startsWith(id));
        if (!invite) {
          return sendJson(res, 404, { retcode: 1, message: '邀请码不存在' });
        }
        codeHash = invite.codeHash;
      }
      await store.revokeInvite(codeHash);
      await audit('invite_revoke', { code: (code || id).slice(0, 4) + '****' }, req, null);
      return sendJson(res, 200, { retcode: 0, message: '邀请码已作废' });
    }

    // Admin management (superadmin only).
    if (pathname === '/admins/admins' && method === 'GET') {
      const admin = await requireAdmin(req, res, ['superadmin']);
      if (!admin) return;
      const admins = await store.listAdmins();
      return sendJson(res, 200, {
        retcode: 0,
        data: { admins: admins.map((a) => ({ username: a.username, role: a.role })) },
      });
    }

    const adminRoleMatch = /^\/admins\/admins\/([^/]+)\/role$/.exec(pathname);
    if (adminRoleMatch && method === 'POST') {
      const admin = await requireAdmin(req, res, ['superadmin']);
      if (!admin) return;
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      const username = decodeURIComponent(adminRoleMatch[1]);
      const role = body && body.role;
      if (!['admin', 'superadmin', 'auditor'].includes(role)) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid role' });
      }
      const target = await store.getAdminByName(username);
      if (!target) {
        return sendJson(res, 404, { retcode: 1, message: 'admin not found' });
      }
      target.role = role;
      await store.updateAdmin(target);
      await audit('admin_set_role', { admin: admin.username, target: username, role }, req, null);
      return sendJson(res, 200, { retcode: 0, message: 'OK' });
    }

    const adminPasswordResetMatch = /^\/admins\/admins\/([^/]+)\/password$/.exec(pathname);
    if (adminPasswordResetMatch && method === 'POST') {
      const admin = await requireAdmin(req, res, ['superadmin']);
      if (!admin) return;
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      const username = decodeURIComponent(adminPasswordResetMatch[1]);
      const password = asString(body && body.password);
      if (
        !password ||
        password.length < 8 ||
        password.length > 64 ||
        !/\p{L}/u.test(password) ||
        !/\p{N}/u.test(password)
      ) {
        return sendJson(res, 400, { retcode: 1, message: '密码需 8-64 位且包含字母和数字' });
      }
      const target = await store.getAdminByName(username);
      if (!target) {
        return sendJson(res, 404, { retcode: 1, message: 'admin not found' });
      }
      target.passwordHash = await hashPasswordAsync(password);
      target.failedLoginCount = 0;
      target.lockUntil = 0;
      target.lockLevel = 0;
      await store.updateAdmin(target);
      await audit('admin_reset_password', { admin: admin.username, target: username }, req, null);
      return sendJson(res, 200, { retcode: 0, message: 'OK' });
    }

    const adminDeleteMatch = /^\/admins\/admins\/([^/]+)$/.exec(pathname);
    if (adminDeleteMatch && method === 'DELETE') {
      const admin = await requireAdmin(req, res, ['superadmin']);
      if (!admin) return;
      const username = decodeURIComponent(adminDeleteMatch[1]);
      if (username === admin.username && !admin.bootstrap) {
        return sendJson(res, 400, { retcode: 1, message: '不能删除自己' });
      }
      await store.removeAdmin(username).catch(() => {});
      await audit('admin_delete_admin', { admin: admin.username, target: username }, req, null);
      return sendJson(res, 200, { retcode: 0, message: 'OK' });
    }

    if (pathname === '/authentication/check-username' && method === 'GET') {
      const ip = clientIp(req);
      const ipLimit = await rateLimit(usernameCheckLimiter, `ip:${ip}`, { count: 60, windowSeconds: 60 });
      if (!ipLimit.allowed) {
        return sendJson(res, 429, { retcode: 1, message: '请求过于频繁，请稍后再试' });
      }
      const username = String(url.searchParams.get('username') || '').trim();
      const userMin = regCfg.usernameMinLength || 3;
      const userMax = regCfg.usernameMaxLength || 32;
      const userRe = new RegExp(`^[\\p{L}\\p{N}_-]{${userMin},${userMax}}$`, 'u');
      if (!username || !userRe.test(username)) {
        return sendJson(res, 200, { retcode: 0, data: { valid: false, available: false } });
      }
      const exists = await store.getAccountByName(username);
      return sendJson(res, 200, { retcode: 0, data: { valid: true, available: !exists } });
    }

    if (pathname === '/authentication/email-code' && method === 'POST') {
      const ip = clientIp(req);
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      const requestedPurpose = body && body.purpose;
      const purpose =
        requestedPurpose === 'bind_email' ||
        requestedPurpose === 'change_password' ||
        requestedPurpose === 'unbind_device'
          ? requestedPurpose
          : 'register';
      let email = body && typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      let session = null;
      if (purpose !== 'register') {
        session = await requireWebSession(req, res);
        if (!session) return;
        if (purpose !== 'bind_email') {
          email = (session.account && session.account.email) || '';
        }
      }
      const genericOk = { retcode: 0, message: '若信息有效，验证码已发送' };
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendJson(res, purpose === 'register' ? 200 : 400, {
          retcode: 1,
          message:
            purpose === 'register'
              ? genericOk.message
              : purpose === 'bind_email'
                ? '邮箱格式不正确'
                : '请先在账号中心绑定邮箱',
        });
      }
      const ipLimit = await rateLimit(emailCodeIpLimiter, `ip:${ip}`, { count: 10, windowSeconds: 3600 });
      if (!ipLimit.allowed) {
        return sendJson(res, 429, { retcode: 1, message: '请求过于频繁，请稍后再试' });
      }
      const emailLimit = await rateLimit(emailCodeLimiter, `email:${email}`, { count: 5, windowSeconds: 3600 });
      if (!emailLimit.allowed) {
        return sendJson(res, 429, { retcode: 1, message: '该邮箱请求过于频繁，请稍后再试' });
      }
      if (turnstileEnabled) {
        const turnstileResult = await verifyTurnstile(
          body && (body.cf_turnstile_response || body.turnstile),
          ip,
          config
        );
        if (!turnstileResult.ok) {
          return sendJson(
            res,
            200,
            purpose === 'register'
              ? genericOk
              : { retcode: 1, message: '人机验证未通过，请重试' }
          );
        }
      }
      let inviteCode = '';
      if (purpose === 'register') {
        inviteCode = body && typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';
        const invite = await validateInviteCode(inviteCode);
        if (!invite) {
          return sendJson(res, 200, genericOk);
        }
        if (await store.getAccountByEmail(email)) {
          return sendJson(res, 200, genericOk);
        }
      } else if (purpose === 'bind_email') {
        const other = await store.getAccountByEmail(email);
        if (other && other.id !== session.account.id) {
          return sendJson(res, 409, { retcode: 1, message: '该邮箱已被使用' });
        }
      }
      const existing = await store.getEmailVerification(email);
      const cooldownMs = regCfg.emailCodeCooldownMs || 60000;
      if (existing && Date.now() - new Date(existing.createdAt).getTime() < cooldownMs) {
        return sendJson(res, 429, { retcode: 1, message: '发送过于频繁，请稍后再试' });
      }
      await requestEmailCode({ email, purpose, inviteCode, req });
      return sendJson(res, 200, purpose === 'register' ? genericOk : { retcode: 0, message: '验证码已发送' });
    }

    if (pathname === '/authentication/register' && method === 'POST') {
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      return handleRegister(req, res, body);
    }
    if (pathname === '/authentication/login' && method === 'POST') {
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      return handleWebLogin(req, res, body);
    }
    if (pathname === '/authentication/logout' && method === 'POST') {
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      const uid = asUidString(body && body.uid);
      const account = uid ? await store.getAccountById(uid) : null;
      if (account && verifyToken(asString(body && body.token), account.sessionKey)) {
        account.sessionKey = null;
        account.token = null;
        account.sessionKeyExpiresAt = 0;
        await store.updateAccount(account);
        await audit('player_logout', { username: account.username }, req, account.id);
      }
      return sendJson(res, 200, { retcode: 0, message: 'OK' });
    }
    if (pathname === '/authentication/change_password' && method === 'POST') {
      let body;
      try {
        body = await readBody(req, maxBodyBytes);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid request body' });
      }
      return handleChangePassword(req, res, body);
    }

    // Observed in capture: webstatic version endpoint returns 200 with version JSON.
    if (pathname.startsWith('/admin/mi18n/plat_oversea/') && method === 'GET') {
      return sendCanned(res, 200, '{\n  "version": 51\n}');
    }

    // Authentication web/admin endpoints (kept for compatibility; default method is unavailable).
    if (
      (pathname === '/authentication/type' && method === 'GET') ||
      (pathname === '/authentication/openid/redirect' && method === 'GET') ||
      (pathname === '/hk4e_global/mdk/shield/api/loginByThirdparty' && method === 'POST') ||
      (pathname === '/Api/twitter_login' && method === 'GET') ||
      (pathname === '/sdkTwitterLogin.html' && method === 'GET')
    ) {
      return pathname === '/authentication/type'
        ? sendText(res, 200, 'DefaultAuthentication')
        : serveUnavailable(req, res);
    }

    if (canned[routeKey]) {
      return sendCanned(res, 200, canned[routeKey]);
    }
    const anyKey = `ANY ${pathname}`;
    if (canned[anyKey]) {
      return sendCanned(res, 200, canned[anyKey]);
    }

    if (pathname.startsWith('/hk4e/announcement/') || pathname.startsWith('/admin/mi18n/plat_oversea/')) {
      return sendCanned(res, 200, canned['GET /common/hk4e_global/announcement/api/getAnnList']);
    }

    return sendCanned(res, 404, '{"retcode":404,"message":"Unknown request path"}');
    } catch (e) {
      // Keep the process alive and return a controlled 500 instead of an
      // unhandled rejection (which would leave the client hanging).
      logger.error('[sdk] request handler error:', (e && e.stack) || e);
      if (res.headersSent) {
        try {
          res.end();
        } catch (_) {
          // response already gone
        }
      } else {
        try {
          sendJson(res, 500, { retcode: 1, message: 'internal server error' });
        } catch (_) {
          // Client disconnected while the error response was being written.
          try {
            res.destroy();
          } catch (__) {
            // socket already destroyed
          }
        }
      }
    }
  };
}

module.exports = { createRouter };
