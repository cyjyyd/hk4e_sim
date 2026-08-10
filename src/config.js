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
if (process.env.SDK_LOG_LEVEL) {
  config.log = { ...(config.log || {}), level: process.env.SDK_LOG_LEVEL };
}
if (process.env.TURNSTILE_SITE_KEY || process.env.SDK_TURNSTILE_SITE_KEY) {
  config.turnstile.siteKey = process.env.TURNSTILE_SITE_KEY || process.env.SDK_TURNSTILE_SITE_KEY;
}
if (process.env.TURNSTILE_SECRET || process.env.SDK_TURNSTILE_SECRET_KEY) {
  config.turnstile.secretKey = process.env.TURNSTILE_SECRET || process.env.SDK_TURNSTILE_SECRET_KEY;
}
if (process.env.SDK_TURNSTILE_ENABLED !== undefined) {
  config.turnstile.enabled = process.env.SDK_TURNSTILE_ENABLED !== 'false';
}
if (process.env.SDK_REDIS_PASSWORD) config.redis.password = process.env.SDK_REDIS_PASSWORD;
if (process.env.SDK_MYSQL_HOST) config.mysql.host = process.env.SDK_MYSQL_HOST;
if (process.env.SDK_MYSQL_PORT) config.mysql.port = Number(process.env.SDK_MYSQL_PORT);
if (process.env.SDK_MYSQL_USER) config.mysql.user = process.env.SDK_MYSQL_USER;
if (process.env.SDK_MYSQL_DATABASE) config.mysql.database = process.env.SDK_MYSQL_DATABASE;
if (process.env.SDK_MYSQL_PASSWORD) config.mysql.password = process.env.SDK_MYSQL_PASSWORD;
if (process.env.SDK_EMAIL_CONSOLE_MODE !== undefined) {
  config.email.consoleMode = process.env.SDK_EMAIL_CONSOLE_MODE !== 'false';
}
if (process.env.SDK_EMAIL_TRANSPORT) config.email.transport = process.env.SDK_EMAIL_TRANSPORT;
if (process.env.SDK_EMAIL_FROM) config.email.from = process.env.SDK_EMAIL_FROM;
if (process.env.SDK_SMTP_HOST) config.email.smtp.host = process.env.SDK_SMTP_HOST;
if (process.env.SDK_SMTP_PORT) config.email.smtp.port = Number(process.env.SDK_SMTP_PORT);
if (process.env.SDK_SMTP_USER) config.email.smtp.user = process.env.SDK_SMTP_USER;
if (process.env.SDK_SMTP_PASSWORD) config.email.smtp.password = process.env.SDK_SMTP_PASSWORD;
if (process.env.SDK_SMTP_FROM) config.email.smtp.from = process.env.SDK_SMTP_FROM;
if (process.env.SDK_RESEND_API_KEY) config.email.resend.apiKey = process.env.SDK_RESEND_API_KEY;
if (process.env.SDK_MUIP_HOST) config.muip.host = process.env.SDK_MUIP_HOST;
if (process.env.SDK_MUIP_PORT) config.muip.port = Number(process.env.SDK_MUIP_PORT);
if (process.env.SDK_MUIP_REGION) config.muip.region = process.env.SDK_MUIP_REGION;
if (process.env.SDK_MUIP_SIGN_SECRET) config.muip.signSecret = process.env.SDK_MUIP_SIGN_SECRET;
if (process.env.SDK_MUIP_POLL_INTERVAL_MS) {
  config.muip.pollIntervalMs = Number(process.env.SDK_MUIP_POLL_INTERVAL_MS);
}
if (process.env.SDK_CF_ACCESS_ENABLED !== undefined) {
  config.cloudflareAccess.enabled = process.env.SDK_CF_ACCESS_ENABLED !== 'false';
}
if (process.env.SDK_CF_ACCESS_TEAM_DOMAIN) config.cloudflareAccess.teamDomain = process.env.SDK_CF_ACCESS_TEAM_DOMAIN;
if (process.env.SDK_CF_ACCESS_AUD) config.cloudflareAccess.aud = process.env.SDK_CF_ACCESS_AUD;
if (process.env.SDK_CF_ACCESS_CLIENT_ID) config.cloudflareAccess.serviceTokenClientId = process.env.SDK_CF_ACCESS_CLIENT_ID;
if (process.env.SDK_CF_ACCESS_CLIENT_SECRET) {
  config.cloudflareAccess.serviceTokenClientSecret = process.env.SDK_CF_ACCESS_CLIENT_SECRET;
}
if (process.env.SDK_MAINTENANCE_ENABLED !== undefined) {
  config.maintenance.enabled = process.env.SDK_MAINTENANCE_ENABLED !== 'false';
}

function resolve(p) {
  return path.isAbsolute(p) ? p : path.resolve(root, p);
}

module.exports = { root, config, resolve };
