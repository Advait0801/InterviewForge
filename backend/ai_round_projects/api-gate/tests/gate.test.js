"use strict";
const assert = require("node:assert/strict");
const { beforeEach, describe, test } = require("node:test");
const { Gate } = require("../gate/gate");

describe("gate", () => {
  let time;
  let prices;
  let asked;
  let gate;
  beforeEach(() => {
    time = 0;
    prices = { "/lamp": 30, "/desk": 90 };
    asked = [];
    const fetch = async (route) => {
      asked.push(route);
      time += 20;
      if (!(route in prices)) throw new Error(`No ${route}`);
      return prices[route];
    };
    gate = new Gate({ fetch, now: () => time, ttlMs: 60_000 });
  });

  test("asks the API once and then answers from the cache", async () => {
    assert.equal(await gate.request("ana", "/lamp"), 30);
    assert.equal(await gate.request("ben", "/lamp"), 30);
    assert.deepEqual(asked, ["/lamp"]);
    assert.equal(gate.log.hitRate(), 0.5);
  });

  test("a busy route gets the new price after a minute", async () => {
    await gate.request("ana", "/lamp");
    prices["/lamp"] = 25;
    const seen = [];
    for (let i = 0; i < 4; i++) {
      time += 25_000;
      seen.push(await gate.request("ana", "/lamp"));
    }
    assert.deepEqual(seen, [30, 30, 25, 25]);
  });

  test("an error is not cached", async () => {
    await assert.rejects(gate.request("ana", "/sofa"), /No \/sofa/);
    prices["/sofa"] = 400;
    assert.equal(await gate.request("ana", "/sofa"), 400);
  });

  test("a forgotten route is asked for again", async () => {
    await gate.request("ana", "/desk");
    gate.forget("/desk");
    await gate.request("ana", "/desk");
    assert.deepEqual(asked, ["/desk", "/desk"]);
  });

  test("the log has what everyone asked for", async () => {
    await gate.request("ana", "/lamp");
    await gate.request("ben", "/lamp");
    assert.deepEqual(gate.log.of("ana"), [{ at: 0, client: "ana", route: "/lamp", ms: 20, cached: false }]);
  });
});
