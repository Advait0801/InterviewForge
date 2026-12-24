"use strict";

/** What happened, oldest first. An entry is `{ at, client, route, ms, cached }`. */
class RequestLog {
  constructor({ keep = 100_000 } = {}) {
    this.keep = keep;
    this.items = [];
  }

  add(entry) {
    this.items.push(Object.freeze({ ...entry }));
    if (this.items.length > this.keep) this.items.shift();
  }

  /** The entries, for reports. */
  entries() {
    return this.items;
  }

  /** The entries of one client. */
  of(client) {
    return this.items.filter((entry) => entry.client === client);
  }

  /** The share of requests answered from the cache, from 0 to 1. */
  hitRate() {
    if (this.items.length === 0) return 0;
    return this.items.filter((entry) => entry.cached).length / this.items.length;
  }
}

module.exports = { RequestLog };
