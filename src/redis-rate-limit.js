'use strict';

const HIT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
return { current, ttl }
`;

class RedisRateLimiter {
  constructor(redis, prefix = 'sdk:rl') {
    this.redis = redis;
    this.prefix = prefix;
  }

  async hit(key, limit, windowMs) {
    const redisKey = `${this.prefix}:${key}`;
    const window = Math.max(1, Math.ceil(windowMs));
    const result = await this.redis.eval(HIT_LUA, 1, redisKey, String(window));
    const count = Number(result && result[0]) || 0;
    const ttlMs = Number(result && result[1]);
    const allowed = count <= limit;
    const retryAfter = allowed
      ? 0
      : Math.max(1, Math.ceil((Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : window) / 1000));
    return {
      allowed,
      count,
      limit,
      retryAfter,
    };
  }
}

module.exports = { RedisRateLimiter };
