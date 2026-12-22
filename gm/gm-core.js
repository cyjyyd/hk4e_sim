'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_MUIP = {
  host: '127.0.0.1',
  port: 20011,
  region: 'dev',
  uid: 1,
  signSecret: '',
};
const DEFAULT_MYSQL = {
  host: '127.0.0.1',
  port: 3306,
  user: 'user',
  password: '',
  userDB: 'db_hk4e_user',
  configDB: 'db_hk4e_config',
};
const DEFAULT_SSH = {
  host: '127.0.0.1',
  port: 22,
  user: 'root',
  password: '',
  serverPath: '/srv/hk4e',
};

function readBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(new Error('invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function describeError(e) {
  if (!e) return 'unknown error';
  if (e.cause) {
    const cause = e.cause;
    return `${e.message} (${cause.code || cause.errno || 'cause'}: ${cause.message || String(cause)})`;
  }
  return e.message || String(e);
}

function buildQuery(config, cmd, param) {
  const muip = config.muip || DEFAULT_MUIP;
  const parts = [];
  if (param) {
    for (const [key, value] of Object.entries(param)) {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  }
  const ticket = `juliy@${Math.floor(Date.now() / 1000)}`;
  const query = [parts.join('&'), `cmd=${cmd}`, `region=${encodeURIComponent(muip.region)}`, `ticket=${ticket}`]
    .filter(Boolean)
    .join('&');
  const sign = crypto
    .createHash('sha256')
    .update(query + (muip.signSecret || ''))
    .digest('hex');
  return `http://${muip.host}:${muip.port}/api?${query}&sign=${sign}`;
}

async function muipRequest(config, cmd, param, timeoutMs = 8000) {
  const url = buildQuery(config, cmd, param);
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    data = { retcode: -1, msg: `非 JSON 响应: ${text.slice(0, 200)}` };
  }
  return { status: res.status, data };
}

function runSsh(sshCfg, command, timeoutMs) {
  return new Promise((resolve, reject) => {
    let Client;
    try {
      Client = require('ssh2').Client;
    } catch (e) {
      return reject(new Error('ssh2 未安装，请在 gm 目录执行 npm install'));
    }
    const conn = new Client();
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        conn.end();
        reject(new Error('SSH 执行超时'));
      }
    }, timeoutMs);
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      conn.end();
      fn(arg);
    };
    conn.on('ready', () => {
      conn.exec(command, (err, stream) => {
        if (err) return finish(reject, err);
        stream.on('close', (code) => finish(resolve, { stdout, stderr, code }));
        stream.on('data', (d) => { stdout += d.toString(); });
        stream.stderr.on('data', (d) => { stderr += d.toString(); });
      });
    });
    conn.on('error', (err) => finish(reject, err));
    conn.connect({
      host: sshCfg.host,
      port: Number(sshCfg.port) || 22,
      username: sshCfg.user,
      password: sshCfg.password,
      readyTimeout: 8000,
    });
  });
}

function redactSecrets(config) {
  const copy = {
    ...config,
    muip: { ...(config.muip || {}) },
    mysql: { ...(config.mysql || {}) },
    ssh: { ...(config.ssh || {}) },
  };
  if (copy.muip.signSecret) copy.muip.signSecret = '********';
  if (copy.mysql.password) copy.mysql.password = '********';
  if (copy.ssh.password) copy.ssh.password = '********';
  return copy;
}

function keepSecret(next, prev) {
  if (next === '********' || next === undefined || next === null) return prev || '';
  return next;
}

function isReadOnlySql(sql) {
  const text = String(sql || '').trim().replace(/;+\s*$/, '');
  if (!/^(SELECT|SHOW|DESCRIBE|DESC)\b/i.test(text)) return false;
  if (/;|--|\/\*|#/.test(text)) return false;
  if (/\b(INTO\s+(OUTFILE|DUMPFILE)|LOAD_FILE\s*\(|SLEEP\s*\(|BENCHMARK\s*\(|GET_LOCK\s*\()/i.test(text)) {
    return false;
  }
  return true;
}

function createGmApiHandler({ dataDir, readConfig, writeConfig, logger = console }) {
  const dataCache = new Map();

  function parseDataFile(name) {
    const file = path.join(dataDir, name);
    if (!fs.existsSync(file)) return null;
    const stat = fs.statSync(file);
    const cached = dataCache.get(name);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.items;
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const items = [];
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('//')) continue;
      const idx = trimmed.indexOf(':');
      if (idx <= 0) continue;
      const id = trimmed.slice(0, idx).trim();
      const label = trimmed.slice(idx + 1).trim();
      if (/^\d+$/.test(id) && label) items.push({ id, name: label });
    }
    dataCache.set(name, { mtimeMs: stat.mtimeMs, items });
    return items;
  }

  async function handleApi(req, res, url) {
    const pathname = url.pathname;
    const config = await readConfig();

    if (pathname === '/api/config' && req.method === 'GET') {
      return sendJson(res, 200, { retcode: 0, data: redactSecrets(config) });
    }
    if (pathname === '/api/config' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid JSON' });
      }
      if (body.muip) {
        const nextMuip = { ...DEFAULT_MUIP, ...config.muip, ...body.muip };
        nextMuip.signSecret = keepSecret(body.muip.signSecret, config.muip && config.muip.signSecret);
        config.muip = nextMuip;
        const port = Number(config.muip.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          return sendJson(res, 400, { retcode: 1, message: 'MUIP 端口无效' });
        }
      }
      if (body.mysql) {
        const nextMysql = { ...DEFAULT_MYSQL, ...config.mysql, ...body.mysql };
        nextMysql.password = keepSecret(body.mysql.password, config.mysql && config.mysql.password);
        config.mysql = nextMysql;
      }
      if (body.ssh) {
        const nextSsh = { ...DEFAULT_SSH, ...config.ssh, ...body.ssh };
        nextSsh.password = keepSecret(body.ssh.password, config.ssh && config.ssh.password);
        config.ssh = nextSsh;
      }
      if (body.bind) config.bind = { ...(config.bind || {}), ...body.bind };
      if (Array.isArray(body.templates)) config.templates = body.templates;
      await writeConfig(config);
      return sendJson(res, 200, { retcode: 0, data: redactSecrets(config) });
    }

    if (pathname === '/api/test' && req.method === 'POST') {
      let body = {};
      try {
        body = await readBody(req);
      } catch (e) { /* ignore */ }
      const testConfig = body.muip ? { muip: { ...config.muip, ...body.muip } } : config;
      try {
        const result = await muipRequest(testConfig, 1101, null);
        return sendJson(res, 200, {
          retcode: 0,
          data: { status: result.status, muip: result.data },
          ok: result.data && result.data.retcode === 0,
        });
      } catch (e) {
        return sendJson(res, 200, { retcode: 1, message: describeError(e), ok: false });
      }
    }

    if (pathname === '/api/online' && req.method === 'POST') {
      let body = {};
      try {
        body = await readBody(req);
      } catch (e) { /* ignore */ }
      const requestConfig = body.muip
        ? { ...config, muip: { ...config.muip, ...body.muip } }
        : config;
      try {
        const result = await muipRequest(requestConfig, 1101, null);
        const count =
          result.data &&
          result.data.data &&
          (result.data.data.online_player_num_except_sub_account !== undefined
            ? result.data.data.online_player_num_except_sub_account
            : result.data.data.online_player_num);
        return sendJson(res, 200, { retcode: 0, data: { count: Number(count) || 0 }, raw: result.data });
      } catch (e) {
        return sendJson(res, 200, { retcode: 1, message: describeError(e) });
      }
    }

    if (pathname === '/api/cmd' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid JSON' });
      }
      const msg = String(body.msg || '').trim();
      const uid = String(body.uid || config.muip.uid || '').trim();
      if (!msg) return sendJson(res, 400, { retcode: 1, message: '指令不能为空' });
      if (!uid) return sendJson(res, 400, { retcode: 1, message: 'UID 不能为空' });
      try {
        const result = await muipRequest(config, 1116, { uid, msg });
        return sendJson(res, 200, { retcode: 0, data: result.data });
      } catch (e) {
        return sendJson(res, 200, { retcode: 1, message: describeError(e) });
      }
    }

    if (pathname === '/api/mail' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid JSON' });
      }
      const uids = Array.isArray(body.uids)
        ? body.uids.map(String).filter(Boolean)
        : [String(body.uid || '').trim()].filter(Boolean);
      if (uids.length === 0) return sendJson(res, 400, { retcode: 1, message: '收件 UID 不能为空' });
      const param = {
        sender: String(body.sender || 'WDGenKit'),
        title: String(body.title || ''),
        content: String(body.content || ''),
        item_list: String(body.item_list || ''),
        expire_time: String(body.expire_time || Math.floor(Date.now() / 1000) + 86400),
        is_collectible: String(!!body.is_collectible),
      };
      const results = [];
      for (const uid of uids) {
        try {
          const result = await muipRequest(config, 1005, { ...param, uid });
          results.push({ uid, ok: !!(result.data && result.data.retcode === 0), data: result.data });
        } catch (e) {
          results.push({ uid, ok: false, error: describeError(e) });
        }
      }
      const ok = results.every((r) => r.ok);
      return sendJson(res, 200, { retcode: ok ? 0 : 1, data: { results } });
    }

    if (pathname === '/api/artifact' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid JSON' });
      }
      const itemId = String(body.item_id || '').trim();
      const uid = String(body.uid || config.muip.uid || '').trim();
      if (!itemId || !uid) {
        return sendJson(res, 400, { retcode: 1, message: 'item_id 和 uid 不能为空' });
      }
      const appendIds = Array.isArray(body.appendPropIdList)
        ? body.appendPropIdList
        : String(body.appendPropIdList || '')
            .split(/[,，\s]+/)
            .filter(Boolean)
            .map(Number);
      const extra = JSON.stringify({
        level: Number(body.level) || 1,
        mainPropId: Number(body.mainPropId) || 0,
        appendPropIdList: appendIds,
      });
      try {
        const result = await muipRequest(config, 1127, {
          uid,
          item_id: itemId,
          item_count: String(body.item_count || 1),
          extra_params: extra,
        });
        return sendJson(res, 200, { retcode: 0, data: result.data });
      } catch (e) {
        return sendJson(res, 200, { retcode: 1, message: describeError(e) });
      }
    }

    if (pathname === '/api/templates' && req.method === 'GET') {
      return sendJson(res, 200, { retcode: 0, data: { templates: config.templates || [] } });
    }
    if (pathname === '/api/templates' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid JSON' });
      }
      if (!Array.isArray(body.templates)) {
        return sendJson(res, 400, { retcode: 1, message: 'templates 必须是数组' });
      }
      config.templates = body.templates;
      await writeConfig(config);
      return sendJson(res, 200, { retcode: 0, data: { templates: config.templates } });
    }

    if (pathname === '/api/favorites' && req.method === 'GET') {
      return sendJson(res, 200, { retcode: 0, data: { favorites: config.favorites || {} } });
    }
    if (pathname === '/api/favorites' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid JSON' });
      }
      const category = String(body.category || '').trim();
      const id = String(body.id || '').trim();
      if (!category || !id) {
        return sendJson(res, 400, { retcode: 1, message: 'category 和 id 不能为空' });
      }
      const favorites = config.favorites || {};
      const list = Array.isArray(favorites[category]) ? favorites[category] : [];
      const index = list.findIndex((x) => String(x.id) === id);
      if (body.remove || index >= 0) {
        if (index >= 0) list.splice(index, 1);
      } else {
        list.push({ id, name: String(body.name || '').trim() || id });
      }
      favorites[category] = list;
      config.favorites = favorites;
      await writeConfig(config);
      return sendJson(res, 200, { retcode: 0, data: { favorites } });
    }

    if (pathname === '/api/mysql/test' && req.method === 'POST') {
      let body = {};
      try {
        body = await readBody(req);
      } catch (e) { /* ignore */ }
      const mysqlCfg = { ...config.mysql, ...(body.mysql || {}) };
      try {
        const mysql = require('mysql2/promise');
        const conn = await mysql.createConnection({
          host: mysqlCfg.host,
          port: Number(mysqlCfg.port) || 3306,
          user: mysqlCfg.user,
          password: mysqlCfg.password,
          database: mysqlCfg.userDB,
          connectTimeout: 5000,
        });
        await conn.query('SELECT 1');
        await conn.end();
        return sendJson(res, 200, { retcode: 0, ok: true });
      } catch (e) {
        return sendJson(res, 200, { retcode: 1, ok: false, message: describeError(e) });
      }
    }

    if (pathname === '/api/mysql/query' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid JSON' });
      }
      const sql = String(body.sql || '').trim();
      if (!isReadOnlySql(sql)) {
        return sendJson(res, 400, { retcode: 1, message: '只允许 SELECT / SHOW / DESCRIBE 查询' });
      }
      const mysqlCfg = { ...config.mysql, ...(body.mysql || {}) };
      try {
        const mysql = require('mysql2/promise');
        const conn = await mysql.createConnection({
          host: mysqlCfg.host,
          port: Number(mysqlCfg.port) || 3306,
          user: mysqlCfg.user,
          password: mysqlCfg.password,
          database: body.database || mysqlCfg.userDB,
          connectTimeout: 5000,
        });
        const [rows, fields] = await conn.query(sql);
        await conn.end();
        return sendJson(res, 200, {
          retcode: 0,
          data: { rows, fields: fields ? fields.map((f) => f.name) : [] },
        });
      } catch (e) {
        return sendJson(res, 200, { retcode: 1, message: describeError(e) });
      }
    }

    if (pathname === '/api/ssh/test' && req.method === 'POST') {
      let body = {};
      try {
        body = await readBody(req);
      } catch (e) { /* ignore */ }
      const sshCfg = { ...config.ssh, ...(body.ssh || {}) };
      try {
        const result = await runSsh(sshCfg, 'echo ok', 8000);
        return sendJson(res, 200, { retcode: 0, ok: true, data: result });
      } catch (e) {
        return sendJson(res, 200, { retcode: 1, ok: false, message: describeError(e) });
      }
    }

    if (pathname === '/api/ssh/exec' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (e) {
        return sendJson(res, 400, { retcode: 1, message: 'invalid JSON' });
      }
      const command = String(body.command || '').trim();
      if (!command) return sendJson(res, 400, { retcode: 1, message: '命令不能为空' });
      const sshCfg = { ...config.ssh, ...(body.ssh || {}) };
      try {
        const result = await runSsh(sshCfg, command, 20000);
        return sendJson(res, 200, { retcode: 0, data: result });
      } catch (e) {
        return sendJson(res, 200, { retcode: 1, message: describeError(e) });
      }
    }

    const dataMatch = /^\/api\/data(?:\/([A-Za-z0-9_]+\.txt))?$/.exec(pathname);
    if (dataMatch && req.method === 'GET') {
      if (!dataMatch[1]) {
        const files = fs.existsSync(dataDir)
          ? fs.readdirSync(dataDir).filter((f) => f.endsWith('.txt')).sort()
          : [];
        return sendJson(res, 200, { retcode: 0, data: { files } });
      }
      const items = parseDataFile(dataMatch[1]);
      if (!items) return sendJson(res, 404, { retcode: 1, message: 'data file not found' });
      return sendJson(res, 200, { retcode: 0, data: { file: dataMatch[1], count: items.length, items } });
    }

    return sendJson(res, 404, { retcode: 1, message: 'not found' });
  }

  return { handleApi };
}

module.exports = {
  createGmApiHandler,
  buildQuery,
  isReadOnlySql,
  redactSecrets,
  DEFAULT_MUIP,
  DEFAULT_MYSQL,
  DEFAULT_SSH,
};
