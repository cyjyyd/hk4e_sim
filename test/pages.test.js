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
  checkScriptSyntax('registration', registrationPage('test-token', config));
  const indexPath = path.join(__dirname, '..', 'index.html');
  const indexHtml = fs.readFileSync(indexPath, 'utf8');
  checkScriptSyntax('index', indexHtml);
  assert.ok(indexHtml.includes('setInterval(refreshStatus, 10000)'), 'index should periodically refresh status');
});

test('GM tool page is valid and artifact substats use dropdown selects', () => {
  const gmPath = path.join(__dirname, '..', 'gm', 'index.html');
  const gmHtml = fs.readFileSync(gmPath, 'utf8');
  checkScriptSyntax('gm', gmHtml);
  assert.ok(gmHtml.includes('id="artifactSubProp1"'), 'artifact substat dropdown should exist');
  assert.ok(gmHtml.includes("api('/api/data/ArtifactSubAttribution.txt')"), 'artifact substat data should be loaded');
  assert.ok(!gmHtml.includes('id="artifactSubProps"'), 'comma-separated substat input should be gone');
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
