"use strict";
const assert = require("node:assert/strict");
const { beforeEach, describe, test } = require("node:test");
const { Limiter } = require("../gate/limiter");

describe("limiter rules", () => {
  let time;
  let limiter;
  beforeEach(() => {
    time = 0;
    limiter = new Limiter({ limit: 2, windowMs: 1000, now: () => time });
  });
  const ask = (at, client = "ana") => {
    time = at;
    return limiter.check(client).allowed;
  };

  test("a refused request costs nothing", () => {
    assert.deepEqual([ask(0), ask(0), ask(500), ask(600)], [true, true, false, false]);
    assert.deepEqual([ask(1000), ask(1000), ask(1000)], [true, true, false]);
  });

  test("the limit holds in every stretch of time", () => {
    assert.deepEqual([ask(0), ask(900)], [true, true]);
    assert.deepEqual([ask(1000), ask(1001)], [true, false]);
  });

  test("a request counts until exactly the window has passed", () => {
    assert.deepEqual([ask(0), ask(0), ask(999), ask(1000)], [true, true, false, true]);
  });

  test("waiting as long as it says is enough", () => {
    ask(100);
    ask(100);
    time = 450;
    const { retryAfterMs } = limiter.check("ana");
    assert.equal(retryAfterMs, 650);
    assert.equal(ask(450 + retryAfterMs), true);
  });

  test("clients do not get in each other's way", () => {
    assert.deepEqual([ask(0), ask(0), ask(1, "ben"), ask(2, "ben"), ask(3, "ben"), ask(4)], [true, true, true, true, false, false]);
  });
});
