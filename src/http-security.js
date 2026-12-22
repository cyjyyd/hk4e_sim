'use strict';

const HTML_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};

function htmlHeaders(extra) {
  return { 'Content-Type': 'text/html; charset=utf-8', ...HTML_SECURITY_HEADERS, ...(extra || {}) };
}

module.exports = { HTML_SECURITY_HEADERS, htmlHeaders };
