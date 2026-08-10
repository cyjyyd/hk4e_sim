'use strict';

class RateLimiter {
  constructor() {
    this.buckets = new Map();
  }

  hit(key, limit, windowMs) {
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket || now - bucket.start >= windowMs) {
      bucket = { start: now, count: 0 };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    const allowed = bucket.count <= limit;
    const retryAfter = allowed
      ? 0
      : Math.max(1, Math.ceil((bucket.start + windowMs - now) / 1000));
    return { allowed, count: bucket.count, limit, retryAfter };
  }

  cleanup(maxAgeMs = 2 * 60 * 60 * 1000) {
    const now = Date.now();
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.start >= maxAgeMs) this.buckets.delete(key);
    }
  }
}

module.exports = { RateLimiter };
