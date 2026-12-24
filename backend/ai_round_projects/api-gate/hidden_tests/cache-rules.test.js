"use strict";
const assert = require("node:assert/strict");
const { beforeEach, describe, test } = require("node:test");
const { Cache } = require("../gate/cache");
const { Gate } = require("../gate/gate");

describe("cache rules", () => {
  let time;
  let cache;
  beforeEach(() => {
    time = 0;
    cache = new Cache({ ttlMs: 1000, maxEntries: 2, now: () => time });
  });

  test("an answer that was read stays longer than one that was not", () => {
    cache.set("a", 1);
    cache.set("b", 2);
    cache.get("a");
    cache.set("c", 3);
    assert.deepEqual([cache.get("a"), cache.get("b"), cache.get("c")], [1, undefined, 3]);
  });

  test("empty values are answers too", () => {
    for (const value of [null, 0, false, ""]) {
      cache.set("a", value);
      assert.equal(cache.get("a"), value);
    }
  });

  test("reading does not make an answer last longer", () => {
    cache.set("a", 1);
    for (time = 100; time < 1000; time += 100) assert.equal(cache.get("a"), 1);
    assert.equal(cache.get("a"), undefined);
  });

  test("an answer that is read all the time still counts as expired", () => {
    cache.set("a", 1);
    time = 700;
    cache.get("a");
    time = 1200;
    assert.equal(cache.size, 0);
  });

  test("the time starts when the answer arrives", async () => {
    const fetch = async () => ((time += 500), time);
    const gate = new Gate({ fetch, now: () => time, ttlMs: 1000 });
    assert.equal(await gate.request("ana", "/lamp"), 500);
    time = 900;
    assert.equal(await gate.request("ana", "/lamp"), 500);
    time = 1499;
    assert.equal(await gate.request("ana", "/lamp"), 500);
    time = 1500;
    assert.equal(await gate.request("ana", "/lamp"), 2000);
  });
});
