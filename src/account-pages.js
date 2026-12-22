'use strict';

const { pageShell } = require('./web-theme');
const { escapeHtml } = require('./html-escape');

function shell(title, body, script) {
  return pageShell(title, body, script);
}

function accountLoginPage(config) {
  const turnstile = (config && config.turnstile) || {};
  const widget = turnstile.enabled && turnstile.siteKey
    ? `<div class="cf-turnstile" data-sitekey="${turnstile.siteKey}" data-response-field-name="cf-turnstile-response"></div>
       <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`
    : '';
  const jsTurnstile = turnstile.enabled && turnstile.siteKey
    ? `const turnstileInput = document.querySelector('[name="cf-turnstile-response"]');
       if (turnstileInput) payload.cf_turnstile_response = turnstileInput.value;`
    : '';
  return shell('WDGenKit · 账号中心登录', `<div class="card narrow"><h1>账号中心</h1>
    <form id="login"><label>用户名</label><input name="username" autocomplete="username" required>
    <label>密码</label><input name="password" type="password" autocomplete="current-password" required>
    ${widget}
    <button type="submit" class="full">登 录</button></form>
    <div id="msg" class="msg"></div>
    <p><a href="/">返回主页</a> ｜ <a href="/register">注册</a> ｜ <a href="/account/forgot-password">忘记密码</a></p></div>`,
    `document.getElementById('login').addEventListener('submit', async e => {
      e.preventDefault(); const f=e.target, msg=document.getElementById('msg');
      const payload={username:f.username.value.trim(),password:f.password.value};
      ${jsTurnstile}
      const r=await fetch('/account/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      const d=await r.json();
      if(d.retcode===0){localStorage.setItem('sdk_web_token',d.data.token);location.href='/account';}
      else{msg.className='msg err';msg.textContent=d.message||'登录失败';if(window.turnstile) window.turnstile.reset();}
    });`);
}

function accountDashboardPage(config) {
  const turnstile = (config && config.turnstile) || {};
  const widget = turnstile.enabled && turnstile.siteKey
    ? `<div class="cf-turnstile" data-sitekey="${turnstile.siteKey}" data-callback="onTurnstileToken" data-expired-callback="onTurnstileExpired"></div>
       <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`
    : '';
  return shell('WDGenKit · 账号中心', `<div class="card"><h1>账号中心</h1>
    <p><a href="/">← 返回主页</a></p>
    <div id="info"></div>
    ${widget}
    <h3>修改密码</h3><form id="pw"><label>当前密码</label><input name="oldPassword" type="password" required>
    <label>新密码</label><input name="newPassword" type="password" required>
    <label>邮箱验证码</label>
    <div class="toolbar"><input name="emailCode" autocomplete="one-time-code" inputmode="numeric" maxlength="6" placeholder="6 位验证码" required>
    <button type="button" id="sendPwCode">发送验证码</button></div>
    <button type="submit">修改</button></form>
    <div id="pwMsg" class="msg"></div>
    <h3>一次性登录码</h3>
    <div class="toolbar"><button type="button" id="genLoginCode">生成登录码</button><button type="button" id="revokeLoginCode" class="danger">作废</button></div>
    <div id="loginCodeBox" class="msg"></div>
    <p class="hint">登录码可作为游戏登录密码使用，单次有效，过期自动失效。</p>
    <h3>绑定/更换邮箱</h3><form id="email"><label>邮箱</label><input name="email" type="email" required>
    <label>邮箱验证码</label>
    <div class="toolbar"><input name="emailCode" autocomplete="one-time-code" inputmode="numeric" maxlength="6" placeholder="6 位验证码" required>
    <button type="button" id="sendEmailCode">发送验证码</button></div>
    <label>当前密码</label><input name="password" type="password" required><button type="submit">绑定</button></form>
    <div id="emailMsg" class="msg"></div>
    <h3>已绑定设备</h3>
    <div class="toolbar"><button type="button" id="sendUnbindCode">发送解绑验证码</button><span class="hint">验证码发送到绑定邮箱</span></div>
    <table id="devices"><thead><tr><th>设备ID</th><th>首次绑定</th><th>操作</th></tr></thead><tbody></tbody></table>
    <div id="devMsg" class="msg"></div>
    <p><button id="logout" class="danger">退出登录</button></p></div>`,
    `const token=localStorage.getItem('sdk_web_token');if(!token)location.href='/account/login';
     const h={'Content-Type':'application/json','Authorization':'Bearer '+token};
     let tsToken='';function onTurnstileToken(t){tsToken=t;}function onTurnstileExpired(){tsToken='';}function tsPayload(extra){if(!tsToken)return null;return Object.assign({turnstile:tsToken},extra||{});}function tsReset(){if(window.turnstile)window.turnstile.reset();tsToken='';}
     async function api(p,o={}){return fetch(p,{...o,headers:{...h,...(o.headers||{})}}).then(r=>r.json());}
     function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
     async function load(){
       const me=await api('/account/me');
       if(me.retcode!==0){location.href='/account/login';return;}
       document.getElementById('info').innerHTML='<p>UID：<b>'+esc(me.data.account.uid)+'</b>｜用户名：'+esc(me.data.account.username)+'｜邮箱：'+esc(me.data.account.email||'未绑定')+'</p>';
       const dev=me.data.account.boundDevices||[];
       document.getElementById('devices').querySelector('tbody').innerHTML=dev.map(d=>'<tr><td>'+esc(d.id)+'</td><td>'+esc(new Date(d.firstSeen).toLocaleString())+'</td><td><button onclick="unbind(\\''+esc(d.id)+'\\')">解绑</button></td></tr>').join('')||'<tr><td colspan="3">无</td></tr>';
     }
     function countdown(btn,label){let left=60;btn.disabled=true;const timer=setInterval(()=>{btn.textContent='重新发送('+left+'s)';if(left<=0){clearInterval(timer);btn.disabled=false;btn.textContent=label;}left--;},1000);}
     document.getElementById('pw').addEventListener('submit',async e=>{e.preventDefault();const f=e.target,m=document.getElementById('pwMsg');const body=tsPayload({oldPassword:f.oldPassword.value,newPassword:f.newPassword.value,emailCode:f.emailCode.value.trim()});if(!body){m.className='msg err';m.textContent='请先完成人机验证';return;}const d=await api('/account/change-password',{method:'POST',body:JSON.stringify(body)});m.className='msg '+(d.retcode===0?'ok':'err');m.textContent=d.message||'OK';tsReset();if(d.retcode===0)load();});
     document.getElementById('sendPwCode').addEventListener('click',async()=>{const m=document.getElementById('pwMsg'),btn=document.getElementById('sendPwCode');const body=tsPayload({purpose:'change_password'});if(!body){m.className='msg err';m.textContent='请先完成人机验证';return;}const d=await api('/authentication/email-code',{method:'POST',body:JSON.stringify(body)});m.className='msg '+(d.retcode===0?'ok':'err');m.textContent=d.message||'发送结果未知';tsReset();if(d.retcode===0)countdown(btn,'发送验证码');else btn.disabled=false;});
     document.getElementById('genLoginCode').addEventListener('click',async()=>{const m=document.getElementById('loginCodeBox');const body=tsPayload({});if(!body){m.className='msg err';m.textContent='请先完成人机验证';return;}const d=await api('/account/login-code',{method:'POST',body:JSON.stringify(body)});m.className='msg '+(d.retcode===0?'ok':'err');tsReset();if(d.retcode!==0){m.textContent=d.message||'生成失败';return;}m.innerHTML='登录码：<b style="font-size:22px;letter-spacing:3px">'+d.data.code+'</b><br><span style="font-size:12px">'+Math.round(d.data.expiresInMs/60000)+' 分钟内单次有效</span>';if(navigator.clipboard){navigator.clipboard.writeText(d.data.code).catch(()=>{});}});
     document.getElementById('revokeLoginCode').addEventListener('click',async()=>{const m=document.getElementById('loginCodeBox');const body=tsPayload({});if(!body){m.className='msg err';m.textContent='请先完成人机验证';return;}const d=await api('/account/login-code',{method:'DELETE',body:JSON.stringify(body)});m.className='msg '+(d.retcode===0?'ok':'err');m.textContent=d.message||'OK';tsReset();});
     document.getElementById('email').addEventListener('submit',async e=>{e.preventDefault();const f=e.target,m=document.getElementById('emailMsg');const body=tsPayload({email:f.email.value.trim(),password:f.password.value,emailCode:f.emailCode.value.trim()});if(!body){m.className='msg err';m.textContent='请先完成人机验证';return;}const d=await api('/account/bind-email',{method:'POST',body:JSON.stringify(body)});m.className='msg '+(d.retcode===0?'ok':'err');m.textContent=d.message||'OK';tsReset();if(d.retcode===0)load();});
     document.getElementById('sendEmailCode').addEventListener('click',async()=>{
       const f=document.getElementById('email');const m=document.getElementById('emailMsg');
       const email=f.email.value.trim();
       if(!email||!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)){m.className='msg err';m.textContent='请先填写正确的邮箱';return;}
       const btn=document.getElementById('sendEmailCode');btn.disabled=true;
       const body=tsPayload({email,purpose:'bind_email'});if(!body){m.className='msg err';m.textContent='请先完成人机验证';btn.disabled=false;return;}
       const d=await api('/authentication/email-code',{method:'POST',body:JSON.stringify(body)});
       m.className='msg '+(d.retcode===0?'ok':'err');m.textContent=d.message||'发送结果未知';
       tsReset();
       if(d.retcode===0){countdown(btn,'发送验证码');}else{btn.disabled=false;}
     });
     document.getElementById('sendUnbindCode').addEventListener('click',async()=>{const m=document.getElementById('devMsg'),btn=document.getElementById('sendUnbindCode');const body=tsPayload({purpose:'unbind_device'});if(!body){m.className='msg err';m.textContent='请先完成人机验证';return;}const d=await api('/authentication/email-code',{method:'POST',body:JSON.stringify(body)});m.className='msg '+(d.retcode===0?'ok':'err');m.textContent=d.message||'发送结果未知';tsReset();if(d.retcode===0)countdown(btn,'发送解绑验证码');else btn.disabled=false;});
     window.unbind=async function(id){const p=prompt('输入当前密码以解绑设备');if(!p)return;const c=prompt('输入发送到绑定邮箱的验证码');if(!c)return;const body=tsPayload({deviceId:id,password:p,emailCode:c});const msgEl=document.getElementById('devMsg');if(!body){msgEl.className='msg err';msgEl.textContent='请先完成人机验证';return;}const d=await api('/account/unbind-device',{method:'POST',body:JSON.stringify(body)});msgEl.className='msg '+(d.retcode===0?'ok':'err');msgEl.textContent=d.message||'OK';tsReset();load();};
     document.getElementById('logout').onclick=async()=>{await api('/account/auth/logout',{method:'POST',body:'{}'});localStorage.removeItem('sdk_web_token');location.href='/account/login';};
     load();`);
}

function forgotPasswordPage(config) {
  const turnstile = (config && config.turnstile) || {};
  const widget = turnstile.enabled && turnstile.siteKey
    ? `<div class="cf-turnstile" data-sitekey="${turnstile.siteKey}" data-response-field-name="cf-turnstile-response"></div>
       <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`
    : '';
  const jsTurnstile = turnstile.enabled && turnstile.siteKey
    ? `const turnstileInput = document.querySelector('[name="cf-turnstile-response"]');
       if (turnstileInput) payload.cf_turnstile_response = turnstileInput.value;`
    : '';
  return shell('WDGenKit · 找回密码', `<div class="card narrow"><h1>找回密码</h1>
    <p class="hint">输入注册时绑定的邮箱，我们将发送重置链接。</p>
    <form id="forgot"><label>邮箱</label><input name="email" type="email" required>
    ${widget}
    <button type="submit" class="full">发送重置链接</button></form>
    <div id="msg" class="msg"></div><p><a href="/">返回主页</a> ｜ <a href="/account/login">返回登录</a></p></div>`,
    `document.getElementById('forgot').addEventListener('submit',async e=>{e.preventDefault();const f=e.target,m=document.getElementById('msg');const payload={email:f.email.value.trim()};${jsTurnstile}const d=await fetch('/authentication/forgot-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}).then(r=>r.json());m.className='msg ok';m.textContent=d.message||'已发送';if(window.turnstile) window.turnstile.reset();});`);
}

function resetPasswordPage(token) {
  return shell('WDGenKit · 重置密码', `<div class="card narrow"><h1>重置密码</h1>
    <form id="reset"><input type="hidden" name="token" value="${escapeHtml(token)}">
    <label>新密码（8-64位，含字母和数字）</label><input name="password" type="password" required><button type="submit" class="full">重置密码</button></form>
    <div id="msg" class="msg"></div><p><a href="/">返回主页</a> ｜ <a href="/account/login">返回登录</a></p></div>`,
    `document.getElementById('reset').addEventListener('submit',async e=>{e.preventDefault();const f=e.target,m=document.getElementById('msg');const d=await fetch('/authentication/reset-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:f.token.value,password:f.password.value})}).then(r=>r.json());m.className='msg '+(d.retcode===0?'ok':'err');m.textContent=d.message||'OK';if(d.retcode===0)setTimeout(()=>location.href='/account/login',1500);});`);
}

module.exports = { accountLoginPage, accountDashboardPage, forgotPasswordPage, resetPasswordPage };
