'use strict';

const crypto = require('crypto');

const MIN_UID = 100000000; // 9 digits, same start as official game UIDs
const MAX_UID = 999999999;

async function allocateUid({ accountStore, gameDb, maxAttempts = 50 }) {
  for (let i = 0; i < maxAttempts; i++) {
    const uid = crypto.randomInt(MIN_UID, MAX_UID + 1);
    if (await accountStore.getAccountById(uid)) continue;
    if (await gameDb.isUidTaken(uid)) continue;
    return uid;
  }
  throw new Error('unable to allocate a unique 9-digit UID');
}

module.exports = { allocateUid, MIN_UID, MAX_UID };
