'use strict';

const fs = require('fs');
const path = require('path');

class AntiCheatWatcher {
  constructor({ config, store, root, gameDb, log = console }) {
    this.config = config.antiCheatWatcher || {};
    this.store = store;
    this.gameDb = gameDb;
    this.root = root;
    this.log = log;
    this.timer = null;
    this.offsets = new Map();
    const maxChunk = Number(this.config.maxChunkBytes);
    const maxChunkFloor =
      Number.isFinite(maxChunk) && maxChunk > 0 ? Math.floor(maxChunk) : 0;
    this.maxChunkBytes = maxChunkFloor >= 1 ? maxChunkFloor : 16 * 1024 * 1024;
    const pollMs = Number(this.config.pollIntervalMs);
    this.pollIntervalMs = Number.isFinite(pollMs) && pollMs >= 1000 ? Math.floor(pollMs) : 30000;
  }

  resolvePath(p) {
    return path.resolve(this.root, p);
  }

  start() {
    if (!this.config.enabled) return;
    for (const key of ['gameserverLog', 'antiLog']) {
      const file = this.resolvePath(this.config[key] || '');
      if (file && fs.existsSync(file)) {
        this.offsets.set(key, fs.statSync(file).size);
      }
    }
    this.timer = setInterval(() => this.poll().catch((e) => {
      this.log.error('[anticheat] poll error:', e.message);
    }), this.pollIntervalMs);
    if (this.timer.unref) this.timer.unref();
    this.log.log(`[anticheat] watcher started (poll=${this.pollIntervalMs}ms)`);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async poll() {
    for (const key of ['gameserverLog', 'antiLog']) {
      const file = this.resolvePath(this.config[key] || '');
      if (!file || !fs.existsSync(file)) continue;
      const stat = fs.statSync(file);
      const last = this.offsets.get(key) || 0;
      let start = stat.size < last ? 0 : last;
      if (start >= stat.size) continue;
      let length = stat.size - start;
      if (length > this.maxChunkBytes) {
        // Huge append (log rotation backfill, debug burst): keep memory bounded
        // and only examine the newest tail.
        this.log.warn(`[anticheat] ${file} grew by ${length} bytes; skipping older tail (cap ${this.maxChunkBytes})`);
        start = stat.size - this.maxChunkBytes;
        length = this.maxChunkBytes;
      }
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(length);
      try {
        fs.readSync(fd, buf, 0, length, start);
      } finally {
        fs.closeSync(fd);
      }
      this.offsets.set(key, stat.size);
      const text = buf.toString('utf8');
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        await this.handleLine(key, line);
      }
    }
  }

  async handleLine(source, line) {
    const uidMatch = /uid[=:](\d+)/.exec(line);
    if (!uidMatch) return;
    const uid = uidMatch[1];
    const signal = this.detectSignal(line);
    if (!signal) return;
    await this.applyBan(uid, signal, line);
  }

  detectSignal(line) {
    const cfg = this.config;
    const lower = line.toLowerCase();
    if (cfg.keywords && cfg.keywords.some((k) => lower.includes(String(k).toLowerCase()))) {
      return { type: 'keyword', reason: 'gameserver 反作弊关键字标记' };
    }
    const speed = /speed:([\d.]+)/.exec(line);
    const speedLimit = /speed_limit:([\d.]+)/.exec(line);
    if (speed && speedLimit && Number(speed[1]) > Number(speedLimit[1]) * (cfg.maxSpeedRatio || 1.5)) {
      return { type: 'speed', reason: `移动速度异常 speed=${speed[1]} limit=${speedLimit[1]}` };
    }
    const damage = /damage:([\d.]+)/.exec(line);
    if (damage && Number(damage[1]) > (cfg.maxDamage || 9999999)) {
      return { type: 'damage', reason: `伤害异常 damage=${damage[1]}` };
    }
    if (/freq|frequency|rate|limit/i.test(lower) && /exceed|超过|超限|abnormal|异常/i.test(lower)) {
      return { type: 'frequency', reason: '包频率/速率异常' };
    }
    return null;
  }

  async applyBan(uid, signal, line) {
    const account = await this.store.getAccountById(uid);
    if (!account) return;
    const cheatCount = (account.cheatCount || 0) + 1;
    account.cheatCount = cheatCount;
    const duration =
      cheatCount >= (this.config.longBanThreshold || 3)
        ? this.config.longBanMs || 2592000000
        : this.config.shortBanMs || 3600000;
    account.banUntil = Date.now() + duration;
    account.banReason = `${signal.reason}（gameserver 反作弊）`;
    await this.store.updateAccount(account);
    if (this.gameDb && typeof this.gameDb.syncBan === 'function') {
      await this.gameDb.syncBan({
        uid: Number(uid),
        reason: account.banReason,
        untilMs: account.banUntil,
      }).catch(() => {});
    }
    if (typeof this.store.addAudit === 'function') {
      await this.store.addAudit({
        action: 'anticheat_ban',
        targetUid: uid,
        detail: { type: signal.type, reason: account.banReason, cheatCount },
      }).catch(() => {});
    }
    this.log.log(
      `[anticheat] banned uid=${uid} type=${signal.type} count=${cheatCount} until=${new Date(account.banUntil).toISOString()}`
    );
  }
}

module.exports = { AntiCheatWatcher };
