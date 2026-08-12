'use strict';

const { pageShell } = require('./web-theme');

function registrationPage(token, config) {
  const turnstile = (config && config.turnstile) || {};
  const regCfg = (config && config.web && config.web.registration) || {};
  const requireEmail = regCfg.requireEmail || regCfg.mode === 'invite';
  const requireInvite = regCfg.requireInviteCode || regCfg.mode === 'invite';
  const turnstileHtml = turnstile.enabled && turnstile.siteKey
    ? `<div class="cf-turnstile" data-sitekey="${turnstile.siteKey}" data-response-field-name="cf-turnstile-response"></div>
       <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`
    : '';
  const turnstileField = turnstile.enabled && turnstile.siteKey
    ? `const turnstileInput = document.querySelector('[name="cf-turnstile-response"]');
       if (turnstileInput) body.cf_turnstile_response = turnstileInput.value;`
    : '';
  return pageShell(
    'WDGenKit · 注册',
    `<div class="card narrow"><h1>创建旅行者账号</h1>
      <form id="reg">
        <input type="hidden" name="token" value="${token}">
        <input type="text" name="website" style="display:none" tabindex="-1" autocomplete="off">
        ${turnstileHtml}
        <label>邀请码</label>
        <input name="inviteCode" autocomplete="off" maxlength="32" placeholder="请输入邀请码" ${requireInvite ? 'required' : ''}>
        <label>用户名</label>
        <input name="username" autocomplete="username" minlength="3" maxlength="32" pattern="[A-Za-z0-9_\\-]{3,32}" title="3-32 位字母、数字、下划线或中划线" placeholder="3-32 位字母、数字、下划线或中划线" required>
        <span id="usernameStatus" class="hint"></span>
        <label>密码（至少 8 位，需含字母和数字）</label>
        <input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="64" placeholder="至少 8 位，需含字母和数字" required>
        <label>确认密码</label>
        <input name="password2" type="password" autocomplete="new-password" minlength="8" maxlength="64" placeholder="再次输入密码" required>
        <label>邮箱${requireEmail ? '' : '（可选，用于找回密码）'}</label>
        <input name="email" type="email" autocomplete="email" placeholder="name@example.com" ${requireEmail ? 'required' : ''}>
        <label>邮箱验证码</label>
        <div class="toolbar">
          <input name="emailCode" autocomplete="one-time-code" inputmode="numeric" maxlength="6" placeholder="6 位验证码" ${requireEmail ? 'required' : ''}>
          <button type="button" id="sendCode">发送验证码</button>
        </div>
        <button type="submit" class="full">注册</button>
      </form>
      <div id="msg" class="msg"></div>
      <p><a href="/">返回主页</a> ｜ <a href="/account/login">已有账号？前往登录</a></p>
    </div>`,
    `document.getElementById('sendCode').addEventListener('click', async () => {
      const f = document.getElementById('reg');
      const msg = document.getElementById('msg');
      const email = f.email ? f.email.value.trim() : '';
      const inviteCode = f.inviteCode ? f.inviteCode.value.trim() : '';
      if (!email || !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) { msg.className='msg err'; msg.textContent='请先填写正确的邮箱'; return; }
      if (f.inviteCode && f.inviteCode.required && !inviteCode) { msg.className='msg err'; msg.textContent='请先填写邀请码'; return; }
      const btn = document.getElementById('sendCode');
      btn.disabled = true;
      const body = { email, purpose: 'register', inviteCode };
      ${turnstileField}
      try {
        const r = await fetch('/authentication/email-code', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body) });
        const d = await r.json();
        msg.className='msg ' + (d.retcode===0?'ok':'err');
        msg.textContent = d.message || '发送结果未知';
        if (window.turnstile) window.turnstile.reset();
        if (d.retcode === 0) {
          let left = 60;
          const timer = setInterval(() => {
            btn.textContent = '重新发送(' + left + 's)';
            if (left <= 0) { clearInterval(timer); btn.disabled = false; btn.textContent = '发送验证码'; }
            left--;
          }, 1000);
        } else {
          btn.disabled = false;
        }
      } catch (e) {
        msg.className='msg err'; msg.textContent='发送失败，请重试'; btn.disabled = false;
        if (window.turnstile) window.turnstile.reset();
      }
    });
    let usernameTimer = null;
    const usernameInput = document.querySelector('input[name="username"]');
    if (usernameInput) usernameInput.addEventListener('input', () => {
      clearTimeout(usernameTimer);
      const value = usernameInput.value.trim();
      const status = document.getElementById('usernameStatus');
      if (!value) { status.textContent = ''; status.className = 'hint'; return; }
      if (!/^[A-Za-z0-9_\\-]{3,32}$/.test(value)) {
        status.textContent = '用户名需为 3-32 位字母、数字、下划线或中划线';
        status.className = 'hint err';
        return;
      }
      status.textContent = '检查中…';
      status.className = 'hint';
      usernameTimer = setTimeout(async () => {
        try {
          const r = await fetch('/authentication/check-username?username=' + encodeURIComponent(value));
          const d = await r.json();
          if (d.retcode === 0 && d.data && d.data.valid) {
            status.textContent = d.data.available ? '✓ 用户名可用' : '✗ 用户名已被使用';
            status.className = 'hint ' + (d.data.available ? 'ok' : 'err');
          }
        } catch (e) {
          status.textContent = '';
          status.className = 'hint';
        }
      }, 350);
    });
    document.getElementById('reg').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const msg = document.getElementById('msg');
      const username = f.username.value.trim();
      const password = f.password.value;
      const password2 = f.password2.value;
      const token = f.token.value;
      const website = f.website.value;
      const email = f.email ? f.email.value.trim() : '';
      const inviteCode = f.inviteCode ? f.inviteCode.value.trim() : '';
      const emailCode = f.emailCode ? f.emailCode.value.trim() : '';
      msg.className = 'msg';
      if (f.inviteCode && f.inviteCode.required && !inviteCode) { msg.textContent = '请填写邀请码'; msg.className = 'msg err'; return; }
      if (f.email && f.email.required && !email) { msg.textContent = '请填写邮箱'; msg.className = 'msg err'; return; }
      if (f.emailCode && f.emailCode.required && !emailCode) { msg.textContent = '请填写邮箱验证码'; msg.className = 'msg err'; return; }
      if (password !== password2) { msg.textContent = '两次密码不一致'; msg.className = 'msg err'; return; }
      if (!/^[A-Za-z0-9_\\-]{3,32}$/.test(username)) { msg.textContent = '用户名格式不正确'; msg.className = 'msg err'; return; }
      if (password.length < 8 || password.length > 64 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
        msg.textContent = '密码需 8-64 位且同时包含字母和数字'; msg.className = 'msg err'; return;
      }
      const body = { username, password, token, website, email, inviteCode, emailCode };
      ${turnstileField}
      const r = await fetch('/authentication/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await r.json();
      if (data.retcode === 0) {
        msg.textContent = '注册成功，UID=' + data.data.uid + '，现在可以在游戏内登录';
        msg.className = 'msg ok';
        f.reset();
      } else {
        msg.textContent = data.message || '注册失败';
        msg.className = 'msg err';
        if (window.turnstile) window.turnstile.reset();
      }
    });`
  );
}

module.exports = { registrationPage };
