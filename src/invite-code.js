'use strict';

const crypto = require('crypto');
const { hashToken } = require('./token-utils');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateInviteCode(length = 12) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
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
  const len = regCfg.inviteCodeLength || 12;
  const days = ttlDays || regCfg.inviteCodeTtlDays || 30;
  const expiresAt = Date.now() + days * 86400000;
  const codes = [];
  for (let i = 0; i < count; i++) {
    const code = generateInviteCode(len);
    await store.createInviteCode({
      codeHash: hashToken(code),
      maxUses,
      expiresAt,
      createdBy,
      note,
    });
    codes.push(code);
  }
  return codes;
}

module.exports = { generateInviteCode, createInviteBatch };
