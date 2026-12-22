'use strict';

const { pageShell } = require('./web-theme');

function loginPage(config) {
  const turnstile = (config && config.turnstile) || {};
  const widget = turnstile.enabled && turnstile.siteKey
    ? `<div class="cf-turnstile" data-sitekey="${turnstile.siteKey}" data-response-field-name="cf-turnstile-response"></div>
       <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`
    : '';
  const jsTurnstile = turnstile.enabled && turnstile.siteKey
    ? `const turnstileInput = document.querySelector('[name="cf-turnstile-response"]');
       if (turnstileInput) payload.cf_turnstile_response = turnstileInput.value;`
    : '';
  return pageShell(
    'WDGenKit · 管理后台登录',
    `<div class="card narrow"><h1>管理后台</h1>
      <form id="login">
        <label>管理员用户名</label><input name="username" autocomplete="username" required>
        <label>密码</label><input name="password" type="password" autocomplete="current-password" required>
        ${widget}
        <button type="submit" class="full">登 录</button>
      </form>
      <div id="msg" class="msg"></div>
      <p><a href="/">返回主页</a> ｜ <a href="/admins/pair">申请创建管理员</a></p>
    </div>`,
    `document.getElementById('login').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.target, msg = document.getElementById('msg');
      const payload = {username:f.username.value.trim(), password:f.password.value};
      ${jsTurnstile}
      const r = await fetch('/admins/auth/login', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload) });
      const d = await r.json();
      if (d.retcode === 0) { localStorage.setItem('sdk_admin_token', d.data.token); location.href='/admins'; }
      else { msg.className='msg err'; msg.textContent = d.message || '登录失败'; if(window.turnstile) window.turnstile.reset(); }
    });`,
    'admin'
  );
}

function pairPage(config) {
  const turnstile = (config && config.turnstile) || {};
  const widget = turnstile.enabled && turnstile.siteKey
    ? `<div class="cf-turnstile" data-sitekey="${turnstile.siteKey}" data-response-field-name="cf-turnstile-response"></div>
       <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`
    : '';
  const jsTurnstile = turnstile.enabled && turnstile.siteKey
    ? `const turnstileInput = document.querySelector('[name="cf-turnstile-response"]');
       if (turnstileInput) payload.cf_turnstile_response = turnstileInput.value;`
    : '';
  return pageShell(
    'WDGenKit · 创建管理员',
    `<div class="card narrow"><h1>创建管理员</h1>
      <p class="hint">填写用户名和密码后，页面会生成一个配对码；请在服务器上执行：
        <code>node src/admin.js approve-admin &lt;配对码&gt;</code> 完成批准。</p>
      <form id="pair">
        <label>管理员用户名</label><input name="username" autocomplete="off" required>
        <label>密码（至少 8 位，含字母和数字）</label><input name="password" type="password" autocomplete="new-password" required>
        ${widget}
        <button type="submit" class="full">生成配对码</button>
      </form>
      <div id="msg" class="msg"></div>
      <p><a href="/">返回主页</a> ｜ <a href="/admins/login">返回登录</a></p>
    </div>`,
    `document.getElementById('pair').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.target, msg = document.getElementById('msg');
      const payload = {username:f.username.value.trim(), password:f.password.value};
      ${jsTurnstile}
      const r = await fetch('/admins/auth/pair', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload) });
      const d = await r.json();
      if (d.retcode === 0) {
        msg.className='msg ok';
        msg.innerHTML = '配对码：<b style="font-size:22px">' + d.data.code + '</b><br>请在服务器执行：<code>node src/admin.js approve-admin ' + d.data.code + '</code>';
      } else { msg.className='msg err'; msg.textContent = d.message || '生成失败'; if(window.turnstile) window.turnstile.reset(); }
    });`,
    'admin'
  );
}

function dashboardPage() {
  return pageShell(
    'WDGenKit · 管理后台',
    `<div class="card">
      <h1>SDK 管理后台</h1>
      <nav class="tabs"><a href="#" id="tab-accounts">账号管理</a><a href="#" id="tab-maintenance">维护模式</a><a href="#" id="tab-audit">审计日志</a><a href="#" id="tab-invites">邀请码</a><a href="#" id="tab-admins">管理员</a><a href="/admins/gm">GM 工具</a><a href="/">主页</a><a href="#" id="logout" style="margin-left:auto">退出</a></nav>
      <div id="content"></div>
    </div>`,
    `const token = localStorage.getItem('sdk_admin_token');
      if (!token) { location.href='/admins/login'; }
      const h = { 'Content-Type':'application/json', 'Authorization':'Bearer ' + token };
      async function api(path, opts={}) { const r = await fetch(path, {...opts, headers:{...h, ...(opts.headers||{})}}); return r.json(); }
      let me = null;
      async function init() {
        me = await api('/admins/me');
        if (me.retcode !== 0) { location.href='/admins/login'; return; }
        if (me.data.role !== 'superadmin') {
          const tabAdmins = document.getElementById('tab-admins');
          if (tabAdmins) tabAdmins.style.display = 'none';
        }
        bindTab('tab-accounts', showAccounts);
        await showAccounts();
      }
      function bindTab(id, fn) {
        const el = document.getElementById(id);
        el.onclick = e => {
          e.preventDefault();
          document.querySelectorAll('nav.tabs a').forEach(a => a.classList.remove('active'));
          el.classList.add('active');
          fn();
        };
      }
      function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
      async function showAccounts() {
        document.getElementById('content').innerHTML = '<h3>账号管理</h3><div class="toolbar"><input id="q" placeholder="搜索用户名/UID"><button onclick="loadAccounts()">搜索</button></div><table id="accounts"><thead><tr><th>UID</th><th>用户名</th><th>密码</th><th>锁定</th><th>封禁</th><th>操作</th></tr></thead><tbody></tbody></table>';
        await loadAccounts();
      }
      window.loadAccounts = async function() {
        const q = (document.getElementById('q')||{}).value || '';
        const d = await api('/admins/accounts' + (q ? '?search=' + encodeURIComponent(q) : ''));
        const tbody = document.querySelector('#accounts tbody');
        if (d.retcode !== 0) { tbody.innerHTML = '<tr><td colspan="6">' + esc(d.message||'加载失败') + '</td></tr>'; return; }
        tbody.innerHTML = d.data.accounts.map(a => \`<tr>
          <td>\${esc(a.id)}</td><td>\${esc(a.username)}</td><td>\${a.passwordSet?'是':'否'}</td><td>\${a.locked?'是':'否'}</td><td>\${a.banned?'是':'否'}</td>
          <td>
            <button onclick="resetPw('\${esc(a.id)}')">改密</button>
            <button onclick="ban('\${esc(a.id)}')">封禁</button>
            <button onclick="unban('\${esc(a.id)}')">解封</button>
            <button class="danger" onclick="del('\${esc(a.id)}')">删除</button>
          </td></tr>\`).join('');
      };
      window.resetPw = async function(uid) { const p = prompt('新密码（8-64位，含字母数字）'); if(!p) return; const d = await api('/admins/accounts/'+uid+'/password', {method:'POST', body:JSON.stringify({password:p})}); alert(d.message||'OK'); await loadAccounts(); };
      window.ban = async function(uid) { const reason = prompt('封禁原因')||'admin'; const ms = Number(prompt('时长(毫秒)')||3600000); const d = await api('/admins/accounts/'+uid+'/ban', {method:'POST', body:JSON.stringify({reason, durationMs:ms})}); alert(d.message||'OK'); await loadAccounts(); };
      window.unban = async function(uid) { const d = await api('/admins/accounts/'+uid+'/unban', {method:'POST', body:'{}'}); alert(d.message||'OK'); await loadAccounts(); };
      window.del = async function(uid) { if(!confirm('确认删除 '+uid+'?')) return; const d = await api('/admins/accounts/'+uid, {method:'DELETE'}); alert(d.message||'OK'); await loadAccounts(); };
      async function showInvites() {
        me = await api('/admins/me');
        const quota = me.data || {};
        const d = await api('/admins/invites');
        const unlimited = quota.inviteLimit === -1;
        const quotaText = unlimited
          ? '<span class="ok">超级管理员：邀请码生成不限次数</span>'
          : '今日已生成 <b>' + (quota.inviteUsedToday||0) + '</b> / <b>' + quota.inviteLimit + '</b>，剩余 <b>' + quota.inviteRemainingToday + '</b>';
        const readonly = quota.role === 'auditor';
        const form = readonly ? '' :
          '<div class="toolbar" style="flex-wrap:wrap;gap:8px">' +
            '<input id="inv-count" type="number" min="1" max="100" value="1" style="width:90px" title="数量">' +
            '<input id="inv-ttl" type="number" min="1" max="365" value="30" style="width:100px" title="有效天数">' +
            '<input id="inv-max" type="number" min="1" max="100" value="1" style="width:90px" title="可用次数">' +
            '<input id="inv-note" placeholder="备注（可选）" style="flex:1;min-width:160px">' +
            '<button onclick="generateInvites()">生成邀请码</button>' +
          '</div><div id="invMsg" class="msg"></div>';
        document.getElementById('content').innerHTML =
          '<h3>邀请码</h3><p class="hint">' + quotaText + '</p>' + form +
          '<table style="margin-top:10px"><thead><tr><th>ID</th><th>状态</th><th>已用/上限</th><th>过期时间</th><th>创建人</th><th>备注</th><th>操作</th></tr></thead><tbody>' +
          (d.data.invites || []).map(inv =>
            '<tr><td><code>' + esc(inv.id) + '</code></td><td>' + esc(inv.status) + '</td><td>' + inv.usedCount + '/' + inv.maxUses + '</td><td>' + esc(inv.expiresAt ? new Date(inv.expiresAt).toLocaleString() : '') + '</td><td>' + esc(inv.createdBy) + '</td><td>' + esc(inv.note) + '</td><td>' +
            (readonly ? '' : '<button class="danger" onclick="revokeInvite(\\'' + inv.id + '\\')">作废</button>') +
            '</td></tr>'
          ).join('') + '</tbody></table>';
      }
      window.generateInvites = async function() {
        const body = {
          count: Math.max(1, Number(document.getElementById('inv-count').value) || 1),
          ttlDays: Math.max(1, Number(document.getElementById('inv-ttl').value) || 30),
          maxUses: Math.max(1, Number(document.getElementById('inv-max').value) || 1),
          note: document.getElementById('inv-note').value.trim() || null,
        };
        const d = await api('/admins/invites', { method:'POST', body: JSON.stringify(body) });
        const msg = document.getElementById('invMsg');
        if (d.retcode !== 0) {
          msg.className = 'msg err';
          msg.textContent = d.message || '生成失败';
          return;
        }
        msg.className = 'msg ok';
        msg.innerHTML = '生成成功：<br>' + (d.data.codes || []).map(c => '<code>' + esc(c) + '</code>').join('<br>');
        await showInvites();
      };
      window.revokeInvite = async function(id) {
        if (!confirm('确认作废该邀请码？')) return;
        const d = await api('/admins/invites/revoke', { method:'POST', body: JSON.stringify({ id }) });
        alert(d.message || 'OK');
        await showInvites();
      };
      async function showAudit() {
        const d = await api('/admins/audit?limit=100');
        document.getElementById('content').innerHTML = '<h3>审计日志</h3><table style="width:100%;table-layout:fixed"><thead><tr><th style="width:20%">时间</th><th style="width:15%">动作</th><th style="width:10%">目标</th><th style="width:12%">IP</th><th style="width:43%">详情</th></tr></thead><tbody>' +
          (d.data.audit||[]).map(x => '<tr><td>'+esc(x.at)+'</td><td>'+esc(x.action)+'</td><td>'+esc(x.targetUid)+'</td><td>'+esc(x.ip)+'</td><td style="word-break:break-all;overflow-wrap:anywhere">'+esc(JSON.stringify(x.detail||{}))+'</td></tr>').join('') + '</tbody></table>';
      }
      async function showMaintenance() {
        const d = await api('/admins/maintenance');
        if (d.retcode !== 0) { document.getElementById('content').innerHTML = '<h3>维护模式</h3><p class="err">' + (d.message||'加载失败') + '</p>'; return; }
        const m = d.data.maintenance || {};
        document.getElementById('content').innerHTML = '<h3>维护模式</h3>' +
          '<label><input type="checkbox" id="m-enabled"' + (m.enabled?' checked':'') + '> 开启维护</label><br>' +
          '<label>维护提示语</label><input id="m-message" value="' + esc(m.message||'') + '">' +
          '<label><input type="checkbox" id="m-game"' + (m.blockGameLogin===false?'':' checked') + '> 阻止游戏登录</label><br>' +
          '<label><input type="checkbox" id="m-reg"' + (m.blockRegister===false?'':' checked') + '> 阻止注册</label><br>' +
          '<label><input type="checkbox" id="m-account"' + (m.blockAccountCenter?' checked':'') + '> 阻止账号中心</label><br>' +
          '<button onclick="saveMaintenance()">保存</button><div id="mMsg" class="msg"></div>';
      }
      window.saveMaintenance = async function() {
        const body = {
          enabled: document.getElementById('m-enabled').checked,
          message: document.getElementById('m-message').value.trim(),
          blockGameLogin: document.getElementById('m-game').checked,
          blockRegister: document.getElementById('m-reg').checked,
          blockAccountCenter: document.getElementById('m-account').checked,
        };
        const d = await api('/admins/maintenance', { method:'POST', body: JSON.stringify(body) });
        const msg = document.getElementById('mMsg');
        msg.className = 'msg ' + (d.retcode===0?'ok':'err');
        msg.textContent = d.message || 'OK';
      };
      async function showAdmins() {
        const d = await api('/admins/admins');
        if (d.retcode !== 0) {
          document.getElementById('content').innerHTML = '<h3>管理员</h3><p class="err">' + (d.message || '加载失败（需要 superadmin 角色）') + '</p>';
          return;
        }
        document.getElementById('content').innerHTML = '<h3>管理员</h3><table><thead><tr><th>用户名</th><th>角色</th><th>操作</th></tr></thead><tbody>' +
          (d.data.admins||[]).map(a => '<tr><td>'+esc(a.username)+'</td><td>'+esc(a.role)+'</td><td><button onclick="setRole(\\''+esc(a.username)+'\\')">改角色</button><button class="danger" onclick="delAdmin(\\''+esc(a.username)+'\\')">删除</button></td></tr>').join('') + '</tbody></table>';
      }
      window.setRole = async function(u) { const role = prompt('角色(admin/superadmin/auditor)'); if(!role) return; const d = await api('/admins/admins/'+encodeURIComponent(u)+'/role', {method:'POST', body:JSON.stringify({role})}); alert(d.message||'OK'); await showAdmins(); };
      window.delAdmin = async function(u) { if(!confirm('删除管理员 '+u+'?')) return; const d = await api('/admins/admins/'+encodeURIComponent(u), {method:'DELETE'}); alert(d.message||'OK'); await showAdmins(); };
      bindTab('tab-maintenance', showMaintenance);
      bindTab('tab-audit', showAudit);
      bindTab('tab-invites', showInvites);
      bindTab('tab-admins', showAdmins);
      document.getElementById('logout').onclick = async () => { await api('/admins/auth/logout', {method:'POST', body:'{}'}); localStorage.removeItem('sdk_admin_token'); location.href='/admins/login'; };
      init();`,
    'admin'
  );
}

module.exports = { loginPage, pairPage, dashboardPage };
