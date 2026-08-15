'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const explicitConfigPath = process.env.SDK_CONFIG_PATH;
const configPath = explicitConfigPath
  ? path.resolve(root, explicitConfigPath)
  : path.join(root, 'config.json');
let config;
if (explicitConfigPath) {
  config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
} else {
  try {
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (e) {
    config = JSON.parse(fs.readFileSync(path.join(root, 'config.example.json'), 'utf8'));
  }
}

// Sensitive values may be overridden by environment variables.
// Missing optional sections in config.json must not crash startup when an
// environment override is present: materialize each section first.
function section(name) {
  if (!config[name] || typeof config[name] !== 'object' || Array.isArray(config[name])) {
    config[name] = {};
  }
  return config[name];
}
function subsection(name, child) {
  const parent = section(name);
  if (!parent[child] || typeof parent[child] !== 'object' || Array.isArray(parent[child])) {
    parent[child] = {};
  }
  return parent[child];
}
const env = process.env;
if (env.SDK_LOG_LEVEL) {
  section('log').level = env.SDK_LOG_LEVEL;
}
if (env.TURNSTILE_SITE_KEY || env.SDK_TURNSTILE_SITE_KEY) {
  section('turnstile').siteKey = env.TURNSTILE_SITE_KEY || env.SDK_TURNSTILE_SITE_KEY;
}
if (env.TURNSTILE_SECRET || env.SDK_TURNSTILE_SECRET_KEY) {
  section('turnstile').secretKey = env.TURNSTILE_SECRET || env.SDK_TURNSTILE_SECRET_KEY;
}
if (env.SDK_TURNSTILE_ENABLED !== undefined) {
  section('turnstile').enabled = env.SDK_TURNSTILE_ENABLED !== 'false';
}
if (env.SDK_REDIS_PASSWORD) section('redis').password = env.SDK_REDIS_PASSWORD;
if (env.SDK_MYSQL_HOST) section('mysql').host = env.SDK_MYSQL_HOST;
if (env.SDK_MYSQL_PORT) section('mysql').port = Number(env.SDK_MYSQL_PORT);
if (env.SDK_MYSQL_USER) section('mysql').user = env.SDK_MYSQL_USER;
if (env.SDK_MYSQL_DATABASE) section('mysql').database = env.SDK_MYSQL_DATABASE;
if (env.SDK_MYSQL_PASSWORD) section('mysql').password = env.SDK_MYSQL_PASSWORD;
if (env.SDK_EMAIL_CONSOLE_MODE !== undefined) {
  section('email').consoleMode = env.SDK_EMAIL_CONSOLE_MODE !== 'false';
}
if (env.SDK_EMAIL_TRANSPORT) section('email').transport = env.SDK_EMAIL_TRANSPORT;
if (env.SDK_EMAIL_FROM) section('email').from = env.SDK_EMAIL_FROM;
if (env.SDK_SMTP_HOST) subsection('email', 'smtp').host = env.SDK_SMTP_HOST;
if (env.SDK_SMTP_PORT) subsection('email', 'smtp').port = Number(env.SDK_SMTP_PORT);
if (env.SDK_SMTP_USER) subsection('email', 'smtp').user = env.SDK_SMTP_USER;
if (env.SDK_SMTP_PASSWORD) subsection('email', 'smtp').password = env.SDK_SMTP_PASSWORD;
if (env.SDK_SMTP_FROM) subsection('email', 'smtp').from = env.SDK_SMTP_FROM;
if (env.SDK_RESEND_API_KEY) subsection('email', 'resend').apiKey = env.SDK_RESEND_API_KEY;
if (env.SDK_MUIP_HOST) section('muip').host = env.SDK_MUIP_HOST;
if (env.SDK_MUIP_PORT) section('muip').port = Number(env.SDK_MUIP_PORT);
if (env.SDK_MUIP_REGION) section('muip').region = env.SDK_MUIP_REGION;
if (env.SDK_MUIP_SIGN_SECRET) section('muip').signSecret = env.SDK_MUIP_SIGN_SECRET;
if (env.SDK_MUIP_POLL_INTERVAL_MS) {
  section('muip').pollIntervalMs = Number(env.SDK_MUIP_POLL_INTERVAL_MS);
}
if (env.SDK_CF_ACCESS_ENABLED !== undefined) {
  section('cloudflareAccess').enabled = env.SDK_CF_ACCESS_ENABLED !== 'false';
}
if (env.SDK_CF_ACCESS_TEAM_DOMAIN) {
  section('cloudflareAccess').teamDomain = env.SDK_CF_ACCESS_TEAM_DOMAIN;
}
if (env.SDK_CF_ACCESS_AUD) section('cloudflareAccess').aud = env.SDK_CF_ACCESS_AUD;
if (env.SDK_CF_ACCESS_CLIENT_ID) {
  section('cloudflareAccess').serviceTokenClientId = env.SDK_CF_ACCESS_CLIENT_ID;
}
if (env.SDK_CF_ACCESS_CLIENT_SECRET) {
  section('cloudflareAccess').serviceTokenClientSecret = env.SDK_CF_ACCESS_CLIENT_SECRET;
}
if (env.SDK_MAINTENANCE_ENABLED !== undefined) {
  section('maintenance').enabled = env.SDK_MAINTENANCE_ENABLED !== 'false';
}

function resolve(p) {
  return path.isAbsolute(p) ? p : path.resolve(root, p);
}

module.exports = { root, config, resolve };
