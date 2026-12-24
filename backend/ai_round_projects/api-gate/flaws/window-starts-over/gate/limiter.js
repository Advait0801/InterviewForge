"use strict";
const { positive } = require("./errors");

/** How often each client may ask. */
class Limiter {
  constructor({ limit, windowMs, now }) {
    this.limit = positive("limit", limit);
    this.windowMs = positive("windowMs", windowMs);
    this.now = now;
    this.clients = new Map();
  }

  /**
   * Asks for one request for `client`, now. Returns `{ allowed, retryAfterMs }`.
   *
   * In any stretch of `windowMs`, wherever it starts, a client gets at most `limit` requests. A request
   * no longer counts once exactly `windowMs` have passed since it.
   *
   * Only requests that were allowed count. One that is refused takes nothing away from the client,
   * however often they try.
   *
   * `retryAfterMs` is 0 for an allowed request. For a refused one it's how long the client has to wait
   * until a request would be allowed.
   */
  check(client) {
    const now = this.now();
    let window = this.clients.get(client);
    if (!window || now - window.start >= this.windowMs) {
      window = { start: now, count: 0 };
      this.clients.set(client, window);
    }
    if (window.count >= this.limit) {
      return { allowed: false, retryAfterMs: window.start + this.windowMs - now };
    }
    window.count += 1;
    return { allowed: true, retryAfterMs: 0 };
  }
}

module.exports = { Limiter };
