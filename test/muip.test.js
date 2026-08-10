'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildQuery, queryOnlinePlayerCount } = require('../src/muip');

test('muip query builds cmd=1101 url and parses online count', async () => {
  const url = buildQuery({ muip: { host: '127.0.0.1', port: 20011, region: 'dev_gio', signSecret: '' } });
  assert.match(url, /^http:\/\/127\.0\.0\.1:20011\/api\?cmd=1101&region=dev_gio&ticket=juliy@\d+&sign=[a-f0-9]{64}$/);

  const originalFetch = global.fetch;
  global.fetch = async (fetchedUrl, opts) => {
    assert.equal(fetchedUrl, url);
    assert.ok(opts && opts.signal);
    return {
      ok: true,
      json: async () => ({
        retcode: 0,
        msg: 'succ',
        data: { online_player_num_except_sub_account: 3 },
      }),
    };
  };
  try {
    const count = await queryOnlinePlayerCount({ muip: { host: '127.0.0.1', port: 20011, region: 'dev_gio' } });
    assert.equal(count, 3);
  } finally {
    global.fetch = originalFetch;
  }
});

test('muip query surfaces non-zero retcode', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    json: async () => ({ retcode: -1, msg: 'bad' }),
  });
  try {
    await assert.rejects(
      queryOnlinePlayerCount({ muip: {} }),
      /MUIP retcode -1: bad/
    );
  } finally {
    global.fetch = originalFetch;
  }
});
