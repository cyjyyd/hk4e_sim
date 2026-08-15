'use strict';

const crypto = require('crypto');
const { hashToken } = require('./token-utils');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateInviteCode(length = 12) {
  const size = Math.min(64, Math.max(8, Math.trunc(Number(length)) || 12));
  let out = '';
  for (let i = 0; i < size; i++) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return out;
}

async function createInviteBatch({
  store,
  config,
  count = 1,
  ttlDays,
  maxUses = 1,
  note = null,
  createdBy = null,
}) {
  const regCfg = (config && config.web && config.web.registration) || {};
  const len = Math.min(64, Math.max(8, Math.trunc(Number(regCfg.inviteCodeLength)) || 12));
  const days = Math.min(365, Math.max(1, Number(ttlDays || regCfg.inviteCodeTtlDays) || 30));
  const uses = Math.min(100, Math.max(1, Number(maxUses) || 1));
  const total = Math.min(1000, Math.max(0, Math.trunc(Number(count) || 0)));
  const expiresAt = Date.now() + days * 86400000;
  const codes = [];
  for (let i = 0; i < total; i++) {
    const code = generateInviteCode(len);
    await store.createInviteCode({
      codeHash: hashToken(code),
      maxUses: uses,
      expiresAt,
      createdBy,
      note,
    });
    codes.push(code);
  }
  return codes;
}

module.exports = { generateInviteCode, createInviteBatch };
