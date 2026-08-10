'use strict';

const crypto = require('crypto');

function buildQuery(config) {
  const muip = (config && config.muip) || {};
  const host = muip.host || '127.0.0.1';
  const port = muip.port || 20011;
  const region = muip.region || 'dev_gio';
  const secret = muip.signSecret || '';
  const ticket = `juliy@${Math.floor(Date.now() / 1000)}`;
  const query = `cmd=1101&region=${region}&ticket=${ticket}`;
  const sign = crypto.createHash('sha256').update(query + secret).digest('hex');
  return `http://${host}:${port}/api?${query}&sign=${sign}`;
}

async function queryOnlinePlayerCount(config, { timeoutMs = 5000 } = {}) {
  const url = buildQuery(config);
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`MUIP HTTP ${res.status}`);
  const data = await res.json();
  if (!data || data.retcode !== 0) {
    throw new Error(`MUIP retcode ${data && data.retcode}: ${data && data.msg}`);
  }
  const raw =
    data.data && data.data.online_player_num_except_sub_account !== undefined
      ? data.data.online_player_num_except_sub_account
      : data.data && data.data.online_player_num;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

module.exports = { buildQuery, queryOnlinePlayerCount };
