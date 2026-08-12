'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { config } = require('../src/config');
const { loginPage, pairPage, dashboardPage } = require('../src/admin-pages');
const { accountLoginPage, accountDashboardPage, forgotPasswordPage, resetPasswordPage } = require('../src/account-pages');
const { registrationPage } = require('../src/register-page');

function checkScriptSyntax(name, html) {
  const m = String(html).match(/<script>([\s\S]*)<\/script>/);
  assert.ok(m, `${name} page should contain an inline script`);
  assert.doesNotThrow(() => new Function(m[1]), `${name} inline script should parse`);
}

function checkTurnstilePayloadVar(name, html) {
  const m = String(html).match(/<script>([\s\S]*)<\/script>/);
  assert.ok(m, `${name} page should contain an inline script`);
  const script = m[1];
  const vars = [...script.matchAll(/if \(turnstileInput\) (\w+)\.cf_turnstile_response/g)].map((x) => x[1]);
  for (const variable of vars) {
    assert.match(
      script,
      new RegExp(`(?:const|let|var)\\s+${variable}\\s*=`),
      `${name} should declare turnstile payload variable ${variable}`
    );
  }
}

test('all admin pages inline scripts are syntactically valid', () => {
  checkScriptSyntax('admin login', loginPage(config));
  checkScriptSyntax('admin pair', pairPage(config));
  checkScriptSyntax('admin dashboard', dashboardPage());
});

test('all account center pages inline scripts are syntactically valid', () => {
  checkScriptSyntax('account login', accountLoginPage());
  checkScriptSyntax('account dashboard', accountDashboardPage());
  checkScriptSyntax('forgot password', forgotPasswordPage());
  checkScriptSyntax('reset password', resetPasswordPage('test-token'));
});

test('registration page and default index page scripts are syntactically valid', () => {
  const regHtml = registrationPage('test-token', config);
  checkScriptSyntax('registration', regHtml);
  assert.ok(regHtml.includes('id="usernameStatus"'), 'registration should show live username status');
  assert.ok(regHtml.includes('/authentication/check-username'), 'registration should check username availability');
  const indexPath = path.join(__dirname, '..', 'index.html');
  const indexHtml = fs.readFileSync(indexPath, 'utf8');
  checkScriptSyntax('index', indexHtml);
  assert.ok(indexHtml.includes('setInterval(refreshStatus, 10000)'), 'index should periodically refresh status');
});

test('GM tool page is valid and artifact substats use dropdown selects', () => {
  const gmPath = path.join(__dirname, '..', 'gm', 'index.html');
  const gmHtml = fs.readFileSync(gmPath, 'utf8');
  checkScriptSyntax('gm', gmHtml);
  assert.ok(gmHtml.includes('id="artifactSubRows"'), 'artifact substat rows container should exist');
  assert.ok(gmHtml.includes('function addArtifactSub()'), 'artifact substat rows should be addable');
  assert.ok(gmHtml.includes('function fuzzyScore('), 'artifact pickers should support fuzzy search');
  assert.ok(gmHtml.includes("api('/api/data/ArtifactSubAttribution.txt')"), 'artifact substat data should be loaded');
  assert.ok(!gmHtml.includes('id="artifactSubProps"'), 'comma-separated substat input should be gone');
  assert.ok(!gmHtml.includes('id="artifactSubProp1"'), 'fixed 4-select layout should be gone');
});

test('turnstile payload variables are declared in every page script', () => {
  const turnstile = { enabled: true, siteKey: '0x_test', secretKey: '', hostname: '' };
  const pages = [
    ['register', registrationPage('test-token', { ...config, turnstile })],
    ['account login', accountLoginPage({ ...config, turnstile })],
    ['forgot password', forgotPasswordPage({ ...config, turnstile })],
    ['admin login', loginPage({ ...config, turnstile })],
    ['admin pair', pairPage({ ...config, turnstile })],
  ];
  for (const [name, html] of pages) checkTurnstilePayloadVar(name, html);
});

test('all page titles carry the WDGenKit brand', () => {
  const pages = [
    loginPage(config),
    pairPage(config),
    dashboardPage(),
    accountLoginPage(),
    accountDashboardPage(),
    forgotPasswordPage(),
    resetPasswordPage('test-token'),
    registrationPage('test-token', config),
    fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8'),
  ];
  for (const html of pages) {
    assert.match(html, /<title>WDGenKit[^<]*<\/title>/);
  }
});

test('pages use the shared theme', () => {
  const adminLogin = loginPage(config);
  const accountLogin = accountLoginPage();
  const reg = registrationPage('test-token', config);
  for (const html of [adminLogin, accountLogin, reg]) {
    assert.ok(html.includes('WDGenKit'));
    assert.ok(html.includes('平行世界线 · 还原神作'));
    assert.ok(html.includes('--gold:#d4b46a'));
    assert.ok(html.includes('/assets/bg-1.jpg'));
  }
  assert.ok(adminLogin.includes('bgimg admin'));
});

test('all pages include favicon links', () => {
  const pages = [
    loginPage(config),
    pairPage(config),
    dashboardPage(),
    accountLoginPage(),
    accountDashboardPage(),
    forgotPasswordPage(),
    resetPasswordPage('test-token'),
    registrationPage('test-token', config),
    fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8'),
    fs.readFileSync(path.join(__dirname, '..', 'gm', 'index.html'), 'utf8'),
  ];
  for (const html of pages) {
    assert.match(html, /<link rel="icon"[^>]*\/assets\/favicon\.svg/);
    assert.match(html, /<link rel="icon"[^>]*\/assets\/favicon\.ico/);
  }
});

test('admin pages reference admins prefix and correct CLI command', () => {
  const pair = pairPage(config);
  const dashboard = dashboardPage();
  assert.ok(pair.includes('/admins/auth/pair'));
  assert.ok(pair.includes('node src/admin.js approve-admin'));
  assert.ok(dashboard.includes('/admins/me'));
  assert.ok(dashboard.includes('/admins/admins'));
  assert.ok(!pair.includes('src/admins.js'));
});
