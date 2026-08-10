'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AntiCheatWatcher } = require('../src/anti-cheat-watcher');

function watcher(overrides = {}) {
  const config = {
    antiCheatWatcher: {
      maxDamage: 9999999,
      maxSpeedRatio: 1.5,
      keywords: ['kick', 'ban', 'cheat'],
      ...overrides,
    },
  };
  return new AntiCheatWatcher({ config, store: {}, root: '/', log: { log() {}, error() {} } });
}

test('detect speed violation when speed exceeds limit', () => {
  const w = watcher();
  const signal = w.detectSignal(
    '[checkMoveSpeed] speed:88 speed_limit:40 motion_state:2 [uid:123, cmd:UnionCmdNotify]'
  );
  assert.equal(signal.type, 'speed');
});

test('detect damage violation when damage exceeds max', () => {
  const w = watcher();
  const signal = w.detectSignal('[COMBAT CHECK] damage:99999999 [uid:123]');
  assert.equal(signal.type, 'damage');
});

test('detect keyword signal', () => {
  const w = watcher();
  const signal = w.detectSignal('kick player uid:123 cheat');
  assert.equal(signal.type, 'keyword');
});

test('normal speed and damage produce no signal', () => {
  const w = watcher();
  assert.equal(w.detectSignal('[checkMoveSpeed] speed:10 speed_limit:40 [uid:123]'), null);
  assert.equal(w.detectSignal('[COMBAT CHECK] damage:1000 [uid:123]'), null);
});
