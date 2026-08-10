'use strict';

class RedisRateLimiter {
  constructor(redis, prefix = 'sdk:rl') {
    this.redis = redis;
    this.prefix = prefix;
  }

  async hit(key, limit, windowMs) {
    const redisKey = `${this.prefix}:${key}`;
    const count = await this.redis.incr(redisKey);
    if (count === 1) {
      await this.redis.expire(redisKey, Math.max(1, Math.ceil(windowMs / 1000)));
    }
    const ttl = await this.redis.ttl(redisKey);
    const allowed = count <= limit;
    return {
      allowed,
      count,
      limit,
      retryAfter: allowed ? 0 : Math.max(1, ttl),
    };
  }
}

module.exports = { RedisRateLimiter };
