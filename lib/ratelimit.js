'use strict';

// Cửa sổ trượt trong bộ nhớ: tối đa `max` lần trong `windowMs` cho mỗi key.
class RateLimiter {
  constructor(max, windowMs) { this.max = max; this.windowMs = windowMs; this.hits = new Map(); }
  take(key, now = Date.now()) {
    const arr = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (arr.length >= this.max) {
      this.hits.set(key, arr);
      return { ok: false, retryAfterSec: Math.ceil((this.windowMs - (now - arr[0])) / 1000) };
    }
    arr.push(now);
    this.hits.set(key, arr);
    return { ok: true };
  }
  blocked(key, now = Date.now()) {
    const arr = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    return arr.length >= this.max ? Math.ceil((this.windowMs - (now - arr[0])) / 1000) : 0;
  }
  reset(key) { this.hits.delete(key); }
  sweep(now = Date.now()) {
    for (const [k, arr] of this.hits) if (!arr.some((t) => now - t < this.windowMs)) this.hits.delete(k);
  }
}

module.exports = { RateLimiter };
