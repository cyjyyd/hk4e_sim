'use strict';

const { logger } = require('./logger');

function resolveTransport(config) {
  const emailCfg = (config && config.email) || {};
  if (emailCfg.transport) return emailCfg.transport;
  if (emailCfg.smtp && emailCfg.smtp.enabled) return 'smtp';
  if (emailCfg.consoleMode !== false) return 'console';
  return 'none';
}

async function deliver({ config, to, subject, text }) {
  const emailCfg = (config && config.email) || {};
  const transport = resolveTransport(config);
  if (transport === 'resend') {
    const resend = emailCfg.resend || {};
    const apiKey = resend.apiKey;
    if (!apiKey) {
      throw new Error('email.transport=resend but email.resend.apiKey is not set');
    }
    const from =
      emailCfg.from ||
      resend.from ||
      'WDGenKit <noreply@wdgenkit.local>';
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from, to, subject, text }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Resend API ${res.status}: ${data.message || JSON.stringify(data)}`);
    }
    logger.info(`[email:resend] sent to=${to} subject=${subject} id=${data.id}`);
    return { sent: true, transport, id: data.id };
  }
  if (transport === 'smtp' || transport === 'sendmail') {
    let nodemailer;
    try {
      nodemailer = require('nodemailer');
    } catch (e) {
      throw new Error(`nodemailer is not installed but email.transport=${transport}`);
    }
    let transporter;
    if (transport === 'smtp') {
      const smtp = emailCfg.smtp || {};
      transporter = nodemailer.createTransport({
        host: smtp.host,
        port: smtp.port || 465,
        secure: smtp.secure !== false,
        auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 15000,
      });
    } else {
      transporter = nodemailer.createTransport({
        sendmail: true,
        newline: 'unix',
        path: emailCfg.sendmailPath || '/usr/sbin/sendmail',
      });
    }
    try {
      await transporter.sendMail({
        from:
          emailCfg.from ||
          (emailCfg.smtp && emailCfg.smtp.from) ||
          (emailCfg.smtp && emailCfg.smtp.user) ||
          'noreply@wdgenkit.local',
        to,
        subject,
        text,
      });
      return { sent: true, transport };
    } finally {
      if (typeof transporter.close === 'function') transporter.close();
    }
  }
  if (transport === 'console' || (emailCfg.consoleMode !== false && transport === 'none')) {
    logger.info(`[email:console] to=${to} subject=${subject}\n${text}`);
    return { sent: false, transport: 'console' };
  }
  return { sent: false, transport: 'none' };
}

async function sendPasswordResetEmail({ config, to, resetUrl }) {
  return deliver({
    config,
    to,
    subject: '【WDGenKit】账号密码重置',
    text: `请点击以下链接重置密码（30 分钟内有效）：\n${resetUrl}\n如果不是你本人操作，请忽略。`,
  });
}

async function sendEmailVerificationCode({ config, to, code, purpose }) {
  const purposeLabel = purpose === 'bind_email' ? '更换绑定邮箱' : '注册账号';
  return deliver({
    config,
    to,
    subject: `【WDGenKit】邮箱验证码（${purposeLabel}）`,
    text: `你的验证码是：${code}\n验证码 10 分钟内有效，请勿泄露给他人。\n本次用途：${purposeLabel}`,
  });
}

module.exports = { deliver, sendPasswordResetEmail, sendEmailVerificationCode, resolveTransport };
