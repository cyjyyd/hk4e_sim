'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { deliver } = require('../src/email');

test('resend transport posts to Resend API and returns the message id', async () => {
  const originalFetch = global.fetch;
  let captured;
  global.fetch = async (url, opts) => {
    captured = { url, opts };
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: 'msg_123' }),
    };
  };
  try {
    const result = await deliver({
      config: {
        email: {
          transport: 'resend',
          from: 'WDGenKit <no-reply@example.test>',
          resend: { apiKey: 're_test' },
        },
      },
      to: 'user@example.test',
      subject: '测试主题',
      text: '测试正文',
    });
    assert.equal(result.sent, true);
    assert.equal(result.transport, 'resend');
    assert.equal(result.id, 'msg_123');
    assert.equal(captured.url, 'https://api.resend.com/emails');
    assert.equal(captured.opts.headers.Authorization, 'Bearer re_test');
    const body = JSON.parse(captured.opts.body);
    assert.equal(body.from, 'WDGenKit <no-reply@example.test>');
    assert.equal(body.to, 'user@example.test');
    assert.equal(body.subject, '测试主题');
  } finally {
    global.fetch = originalFetch;
  }
});

test('resend transport surfaces API errors', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: false,
    status: 422,
    json: async () => ({ message: 'domain not verified' }),
  });
  try {
    await assert.rejects(
      deliver({
        config: {
          email: {
            transport: 'resend',
            resend: { apiKey: 're_test' },
          },
        },
        to: 'user@example.test',
        subject: 's',
        text: 't',
      }),
      /Resend API 422: domain not verified/
    );
  } finally {
    global.fetch = originalFetch;
  }
});
