"use strict";
const assert = require("node:assert/strict");
const { beforeEach, describe, test } = require("node:test");
const { TooManyRequests } = require("../gate/errors");
const { Gate } = require("../gate/gate");
const { Limiter } = require("../gate/limiter");

describe("limiter", () => {
  let time;
  let limiter;
  beforeEach(() => {
    time = 0;
    limiter = new Limiter({ limit: 2, windowMs: 1000, now: () => time });
  });
  const allowed = { allowed: true, retryAfterMs: 0 };

  test("lets requests through up to the limit", () => {
    assert.deepEqual(limiter.check("ana"), allowed);
    assert.deepEqual(limiter.check("ana"), allowed);
  });

  test("refuses the next one and says how long to wait", () => {
    limiter.check("ana");
    time = 300;
    limiter.check("ana");
    time = 400;
    assert.deepEqual(limiter.check("ana"), { allowed: false, retryAfterMs: 600 });
  });

  test("every client has their own limit", () => {
    limiter.check("ana");
    limiter.check("ana");
    assert.deepEqual(limiter.check("ben"), allowed);
  });

  test("after a quiet while everything is allowed again", () => {
    for (let i = 0; i < 3; i++) limiter.check("ana");
    time = 5000;
    assert.deepEqual([limiter.check("ana"), limiter.check("ana")], [allowed, allowed]);
  });

  test("the gate turns a refusal into an error", async () => {
    const gate = new Gate({ fetch: async () => "ok", now: () => time, limit: 1, windowMs: 1000 });
    await gate.request("ana", "/lamp");
    await assert.rejects(gate.request("ana", "/lamp"), (error) => error instanceof TooManyRequests && error.retryAfterMs === 1000);
  });
});
