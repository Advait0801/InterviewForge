"use strict";
const { Cache } = require("./cache");
const { TooManyRequests } = require("./errors");
const { Limiter } = require("./limiter");
const { RequestLog } = require("./log");

/** The entry point. `fetch(route)` asks the real API and returns a promise of its answer. */
class Gate {
  constructor({ fetch, now = Date.now, ttlMs = 60_000, maxEntries = 500, limit, windowMs = 60_000 }) {
    this.fetch = fetch;
    this.now = now;
    this.cache = new Cache({ ttlMs, maxEntries, now });
    this.limiter = limit === undefined ? null : new Limiter({ limit, windowMs, now });
    this.log = new RequestLog();
  }

  /**
   * The answer for a route, from the cache if possible. Without a `limit` everybody may ask as often as
   * they like. Throws TooManyRequests, and whatever `fetch` throws; an error is never cached.
   */
  async request(client, route) {
    const at = this.now();
    if (this.limiter) {
      const { allowed, retryAfterMs } = this.limiter.check(client);
      if (!allowed) throw new TooManyRequests(client, retryAfterMs);
    }
    const stored = this.cache.get(route);
    if (stored !== undefined) {
      this.log.add({ at, client, route, ms: this.now() - at, cached: true });
      return stored;
    }
    const answer = await this.fetch(route);
    if (answer !== undefined) this.cache.set(route, answer);
    this.log.add({ at, client, route, ms: this.now() - at, cached: false });
    return answer;
  }

  /** Forget an answer, for example because the data behind it has changed. */
  forget(route) {
    return this.cache.delete(route);
  }
}

module.exports = { Gate };
