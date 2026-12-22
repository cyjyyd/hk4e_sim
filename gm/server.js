'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createGmApiHandler, DEFAULT_MUIP, DEFAULT_MYSQL, DEFAULT_SSH } = require('./gm-core');

const ROOT = __dirname;
const CONFIG_PATH = path.join(ROOT, 'config.json');
const TEMPLATE_PATH = path.join(ROOT, 'templates.json');
const FAVORITES_PATH = path.join(ROOT, 'favorites.json');
const DATA_DIR = path.join(ROOT, 'data');

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

function readConfig() {
  const cfg = readJson(CONFIG_PATH, {});
  return {
    bind: { host: '127.0.0.1', port: 8765, ...(cfg.bind || {}) },
    muip: { ...DEFAULT_MUIP, ...(cfg.muip || {}) },
    mysql: { ...DEFAULT_MYSQL, ...(cfg.mysql || {}) },
    ssh: { ...DEFAULT_SSH, ...(cfg.ssh || {}) },
    templates: readJson(TEMPLATE_PATH, []),
    favorites: readJson(FAVORITES_PATH, {}),
  };
}

function writeConfig(config) {
  fs.writeFileSync(
    CONFIG_PATH,
    JSON.stringify(
      {
        bind: config.bind,
        muip: config.muip,
        mysql: config.mysql,
        ssh: config.ssh,
      },
      null,
      2
    )
  );
  fs.writeFileSync(TEMPLATE_PATH, JSON.stringify(config.templates || [], null, 2));
  fs.writeFileSync(FAVORITES_PATH, JSON.stringify(config.favorites || {}, null, 2));
}

const { handleApi } = createGmApiHandler({
  dataDir: DATA_DIR,
  readConfig,
  writeConfig,
});

const GM_TOKEN = process.env.GM_TOKEN || crypto.randomBytes(16).toString('hex');

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function gmAuthorized(req) {
  const header = (req.headers && (req.headers['x-gm-token'] || req.headers.authorization)) || '';
  const token = String(header).replace(/^Bearer\s+/i, '').trim();
  return timingSafeEqualStr(token, GM_TOKEN);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    if (!gmAuthorized(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ retcode: 1, message: 'unauthorized' }));
    }
    return handleApi(req, res, url);
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(html);
  }
  if (url.pathname === '/assets/favicon.svg' || url.pathname === '/assets/favicon.ico') {
    const name = path.basename(url.pathname);
    const file = path.join(ROOT, '..', 'assets', name);
    if (fs.existsSync(file)) {
      res.writeHead(200, {
        'Content-Type': name.endsWith('.svg') ? 'image/svg+xml' : 'image/x-icon',
        'Cache-Control': 'public, max-age=86400',
      });
      return res.end(fs.readFileSync(file));
    }
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

const config = readConfig();
server.listen(config.bind.port, config.bind.host, () => {
  const url = `http://${config.bind.host}:${config.bind.port}`;
  console.log(`WDGenKit GM 工具已启动: ${url}`);
  if (!process.env.GM_TOKEN) {
    console.log(`GM Token（本次进程有效，可用 GM_TOKEN 覆盖）: ${GM_TOKEN}`);
  }
  const openCmd =
    process.platform === 'win32'
      ? `start "" "${url}"`
      : process.platform === 'darwin'
        ? `open "${url}"`
        : `xdg-open "${url}"`;
  require('child_process').exec(openCmd, () => {});
});
