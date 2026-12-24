"use strict";
const assert = require("node:assert/strict");
const { beforeEach, describe, test } = require("node:test");
const { Cache } = require("../gate/cache");
const { BadSetting } = require("../gate/errors");

describe("cache", () => {
  let time;
  let cache;
  beforeEach(() => {
    time = 0;
    cache = new Cache({ ttlMs: 1000, maxEntries: 2, now: () => time });
  });

  test("gives back what was stored", () => {
    cache.set("a", { price: 5 });
    assert.deepEqual(cache.get("a"), { price: 5 });
    assert.equal(cache.get("b"), undefined);
  });

  test("an answer can be used until its time is up", () => {
    cache.set("a", 1);
    time = 999;
    assert.equal(cache.get("a"), 1);
    time = 1000;
    assert.equal(cache.get("a"), undefined);
  });

  test("storing again starts the time again", () => {
    cache.set("a", 1);
    time = 900;
    cache.set("a", 2);
    time = 1800;
    assert.equal(cache.get("a"), 2);
  });

  test("the one stored first makes room", () => {
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);
    assert.deepEqual([cache.get("a"), cache.get("b"), cache.get("c")], [undefined, 2, 3]);
  });

  test("expired answers make room before others", () => {
    cache.set("a", 1);
    time = 600;
    cache.set("b", 2);
    time = 1100;
    cache.set("c", 3);
    assert.equal(cache.size, 2);
    assert.equal(cache.get("b"), 2);
  });

  test("settings that make no sense", () => {
    assert.throws(() => new Cache({ ttlMs: 0, maxEntries: 1, now: () => 0 }), BadSetting);
  });
});
