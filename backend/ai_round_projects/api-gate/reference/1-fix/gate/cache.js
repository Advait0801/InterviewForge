"use strict";
const { positive } = require("./errors");

/** Answers that can be used again for a while. The README has the rules. */
class Cache {
  constructor({ ttlMs, maxEntries, now }) {
    this.ttlMs = positive("ttlMs", ttlMs);
    this.maxEntries = positive("maxEntries", maxEntries);
    this.now = now;
    // A Map keeps its keys in the order they were added: the one used longest ago comes first.
    this.entries = new Map();
  }

  /** The stored value, or undefined when there is none or it's too old. */
  get(key) {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    // To the end of the Map, as the last one used. It keeps the time it was stored with.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key, value) {
    this.entries.delete(key);
    this.dropExpired();
    if (this.entries.size >= this.maxEntries) {
      const [oldest] = this.entries.keys();
      this.entries.delete(oldest);
    }
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs });
  }

  delete(key) {
    return this.entries.delete(key);
  }

  /** How many answers could be used right now. */
  get size() {
    this.dropExpired();
    return this.entries.size;
  }

  dropExpired() {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
  }
}

module.exports = { Cache };
