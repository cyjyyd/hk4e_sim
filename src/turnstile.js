'use strict';

const { logger } = require('./logger');

async function verifyTurnstile(response, ip, config) {
  const tc = (config && config.turnstile) || {};
  if (!tc.enabled) return { ok: true, skipped: true };
  if (!response || !tc.secretKey) {
    logger.debug(`[turnstile] skipped: response=${!!response} secret=${!!tc.secretKey}`);
    return { ok: false, skipped: false, errorCodes: ['missing-response'] };
  }
  const body = new URLSearchParams({
    secret: tc.secretKey,
    response,
    remoteip: ip || '',
  });
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(5000),
    });
    const data = await r.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, skipped: false, errorCodes: ['invalid-response'] };
    }
    const ok = !!data.success;
    logger.debug(
      `[turnstile] siteverify host=${tc.hostname || ''} ip=${ip || ''} ok=${ok} codes=${JSON.stringify(data['error-codes'] || [])}`
    );
    if (ok && tc.hostname && (!data.hostname || data.hostname !== tc.hostname)) {
      return { ok: false, skipped: false, errorCodes: ['hostname-mismatch'] };
    }
    return { ok, skipped: false, errorCodes: data['error-codes'] || [] };
  } catch (e) {
    logger.error(`[turnstile] siteverify network error: ${e.message}`);
    return { ok: false, skipped: false, errorCodes: ['network-error'] };
  }
}

module.exports = { verifyTurnstile };
