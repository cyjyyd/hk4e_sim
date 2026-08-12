'use strict';

// Shared Genshin-inspired theme for all SDK web frontends.
// Dark starry sky + glass cards + gold/teal accents, no framework dependencies.

const themeCss = `
:root{
  --bg0:#070e1d; --bg1:#0c1930; --bg2:#102442;
  --gold:#d4b46a; --gold-soft:#f0dcb0; --teal:#5bc0be; --teal-soft:#a7e3df;
  --ink:#e9e2d0; --muted:#93a1b5;
  --line:rgba(212,180,106,.28); --card-border:rgba(212,180,106,.34);
  --danger:#e06060; --danger-soft:#ff9b9b;
}
*{box-sizing:border-box}
html,body{min-height:100%}
body{
  margin:0; padding:30px 16px; color:var(--ink);
  font-family:"Segoe UI","PingFang SC","Microsoft YaHei","Helvetica Neue",sans-serif;
  background:
    radial-gradient(1100px 680px at 12% -12%, rgba(70,125,200,.24), transparent 60%),
    radial-gradient(900px 620px at 108% 8%, rgba(91,192,190,.16), transparent 55%),
    radial-gradient(820px 720px at 50% 118%, rgba(135,90,35,.20), transparent 62%),
    linear-gradient(160deg,var(--bg0),var(--bg1) 55%,var(--bg2));
  min-height:100vh; overflow-x:hidden;
}
body::before,body::after{
  content:""; position:fixed; inset:0; pointer-events:none; z-index:0;
}
body::before{
  background-image:
    radial-gradient(1px 1px at 22px 33px, rgba(255,255,255,.85), transparent),
    radial-gradient(1px 1px at 88px 122px, rgba(240,220,176,.8), transparent),
    radial-gradient(1.4px 1.4px at 150px 48px, rgba(255,255,255,.7), transparent),
    radial-gradient(1px 1px at 215px 155px, rgba(255,255,255,.6), transparent),
    radial-gradient(1.2px 1.2px at 47px 178px, rgba(240,220,176,.7), transparent);
  background-size:260px 260px; opacity:.30;
  animation:twinkle 9s ease-in-out infinite alternate;
}
body::after{
  background-image:
    radial-gradient(1px 1px at 64px 74px, rgba(255,255,255,.65), transparent),
    radial-gradient(1.3px 1.3px at 130px 190px, rgba(167,227,223,.6), transparent),
    radial-gradient(1px 1px at 192px 96px, rgba(255,255,255,.5), transparent),
    radial-gradient(1.1px 1.1px at 244px 170px, rgba(240,220,176,.55), transparent);
  background-size:320px 320px; opacity:.18;
  animation:twinkle 13s ease-in-out infinite alternate-reverse;
}
@keyframes twinkle{from{opacity:.12}to{opacity:.5}}
.bgimg{
  position:fixed; inset:0; z-index:-1; pointer-events:none;
  background:
    linear-gradient(rgba(7,14,29,.72), rgba(7,14,29,.88)),
    url('/assets/bg-1.jpg?v=2') center/cover no-repeat;
}
.bgimg.admin{
  background:
    linear-gradient(rgba(7,14,29,.74), rgba(7,14,29,.90)),
    url('/assets/bg-2.jpg?v=2') center/cover no-repeat;
}
.wrap{position:relative;z-index:1;max-width:780px;margin:0 auto}
.brand{text-align:center;margin:4px 0 24px}
.emblem{
  width:58px;height:58px;margin:0 auto 10px;display:flex;align-items:center;justify-content:center;
  color:var(--gold);font-size:26px;border:1px solid var(--line);border-radius:50%;
  background:radial-gradient(circle at 35% 30%, rgba(255,255,255,.14), rgba(255,255,255,.02) 60%);
  box-shadow:0 0 26px rgba(212,180,106,.20), inset 0 0 14px rgba(212,180,106,.12);
}
.brand-name{
  font-family:Georgia,"Noto Serif SC","STSong",serif; font-size:22px; letter-spacing:6px;
  color:var(--gold-soft); text-shadow:0 0 18px rgba(212,180,106,.32);
}
.brand-tagline{font-size:12px;letter-spacing:4px;color:var(--muted);margin-top:6px}
.brand-line{width:120px;height:1px;margin:12px auto 0;background:linear-gradient(90deg,transparent,var(--gold),transparent)}
.card{
  position:relative; background:rgba(255,255,255,.055);
  border:1px solid var(--card-border); border-radius:16px; padding:30px 32px;
  box-shadow:0 20px 55px rgba(0,0,0,.38), inset 0 1px 0 rgba(255,255,255,.06);
  backdrop-filter:blur(12px); -webkit-backdrop-filter:blur(12px);
}
.card::before,.card::after{
  content:""; position:absolute; width:30px; height:30px; border-color:var(--gold);
  border-style:solid; opacity:.85; pointer-events:none;
}
.card::before{top:-1px;left:-1px;border-width:2px 0 0 2px;border-radius:16px 0 0 0}
.card::after{bottom:-1px;right:-1px;border-width:0 2px 2px 0;border-radius:0 0 16px 0}
.card.narrow{max-width:460px;margin:0 auto}
.card h1{
  margin:0 0 22px; text-align:center; font-family:Georgia,"Noto Serif SC","STSong",serif;
  font-size:21px; font-weight:600; letter-spacing:5px; color:var(--gold-soft);
  text-shadow:0 0 18px rgba(212,180,106,.30);
}
.card h3{
  margin:22px 0 10px; font-size:15px; letter-spacing:2px; color:var(--gold-soft);
  border-left:3px solid var(--gold); padding-left:10px;
}
label{display:block;margin:14px 0 6px;font-size:13px;letter-spacing:1px;color:var(--gold-soft)}
input,select{
  width:100%; background:rgba(7,14,29,.62); border:1px solid rgba(212,180,106,.26);
  color:var(--ink); border-radius:9px; padding:11px 12px; font-size:14px; outline:none;
  transition:border-color .2s, box-shadow .2s;
}
input:focus,select:focus{border-color:var(--gold);box-shadow:0 0 0 3px rgba(212,180,106,.16)}
input::placeholder{color:rgba(147,161,181,.65)}
button{
  cursor:pointer; border:0; border-radius:9px; padding:11px 18px; font-size:14px;
  letter-spacing:2px; color:#101b2d; font-weight:600;
  background:linear-gradient(135deg,#f3dfae,var(--gold) 55%,#b9924d);
  box-shadow:0 6px 18px rgba(212,180,106,.22); transition:transform .15s, box-shadow .2s, filter .2s;
}
button:hover{filter:brightness(1.08);box-shadow:0 8px 24px rgba(212,180,106,.34);transform:translateY(-1px)}
button:active{transform:translateY(0)}
button.danger{
  color:#fff; background:linear-gradient(135deg,#f09090,var(--danger) 60%,#a63a3a);
  box-shadow:0 6px 18px rgba(224,96,96,.20);
}
button.danger:hover{box-shadow:0 8px 24px rgba(224,96,96,.32)}
button.full{width:100%;margin-top:18px}
table{width:100%;border-collapse:collapse;font-size:13px;margin-top:10px}
th{
  background:rgba(212,180,106,.14); color:var(--gold-soft); text-align:left; padding:10px 9px;
  border-bottom:1px solid var(--line); letter-spacing:1px; font-weight:600;
}
td{padding:10px 9px;border-bottom:1px solid rgba(255,255,255,.06)}
tbody tr:hover td{background:rgba(212,180,106,.06)}
.toolbar{display:flex;gap:8px;margin:14px 0 4px}
.toolbar input{flex:1}
.toolbar button{white-space:nowrap}
nav.tabs{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 18px;padding-bottom:12px;border-bottom:1px solid var(--line)}
nav.tabs a{
  color:var(--muted); text-decoration:none; font-size:14px; letter-spacing:1px;
  padding:7px 15px; border-radius:20px; border:1px solid transparent; transition:all .2s;
}
nav.tabs a:hover{color:var(--gold-soft);border-color:var(--line)}
nav.tabs a.active{
  color:#101b2d; background:linear-gradient(135deg,var(--gold-soft),var(--gold));
  border-color:var(--gold); font-weight:600;
}
a{color:var(--teal-soft);text-decoration:none;border-bottom:1px dotted rgba(91,192,190,.45)}
a:hover{color:var(--gold-soft)}
code{
  background:rgba(7,14,29,.72); border:1px solid var(--line); color:var(--gold-soft);
  padding:2px 8px; border-radius:6px; font-size:12px; word-break:break-all;
}
.msg{margin-top:14px;font-size:14px;min-height:18px;letter-spacing:.5px}
.ok{color:var(--teal-soft)} .err{color:var(--danger-soft)}
.foot{text-align:center;color:rgba(147,161,181,.75);font-size:12px;letter-spacing:2px;margin-top:26px}
.cf-turnstile{margin:14px 0}
.hint{color:var(--muted);font-size:13px;line-height:1.8}
@media (max-width:560px){
  body{padding:18px 10px}
  .card{padding:22px 18px}
  .brand-name{letter-spacing:3px}
}
`;

function pageShell(title, bodyHtml, script, bgClass = '') {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <link rel="icon" type="image/svg+xml" href="/assets/favicon.svg?v=3">
  <link rel="icon" type="image/x-icon" href="/assets/favicon.ico?v=3">
  <style>${themeCss}</style>
</head>
<body>
  <div class="bgimg ${bgClass}" aria-hidden="true"></div>
  <div class="wrap">
    <div class="brand">
      <div class="emblem">✦</div>
      <div class="brand-name">WDGenKit</div>
      <div class="brand-tagline">平行世界线 · 还原神作</div>
      <div class="brand-line"></div>
    </div>
    ${bodyHtml}
    <div class="foot">✦ 愿风指引你的道路 ✦</div>
  </div>
  <script>${script}</script>
</body>
</html>`;
}

function maintenanceBody(message) {
  return `<div class="card narrow"><h1>维护中</h1>
    <p class="hint" style="text-align:center">${String(message || '服务器维护中，请稍后再试').replace(/[<>&"]/g, '')}</p>
    <p style="text-align:center"><a href="/">返回主页</a></p>
  </div>`;
}

module.exports = { themeCss, pageShell, maintenanceBody };
