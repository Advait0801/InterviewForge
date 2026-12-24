"use strict";
const assert = require("node:assert/strict");
const { describe, test } = require("node:test");
const { durations } = require("../gate/report");

const entry = (route, ms) => ({ at: 0, client: "ana", route, ms, cached: false });
const cpuSeconds = () => process.cpuUsage().user / 1e6;

describe("durations", () => {
  test("an empty log", () => {
    assert.deepEqual(durations([]), []);
  });

  test("one route", () => {
    const entries = [310, 120, 250, 140, 190].map((ms) => entry("/lamp", ms));
    assert.deepEqual(durations(entries), [{ route: "/lamp", requests: 5, median: 190, p95: 310, slowest: 310 }]);
  });

  test("the slowest route comes first", () => {
    const entries = [entry("/lamp", 20), entry("/desk", 75), entry("/lamp", 30), entry("/chair", 30)];
    assert.deepEqual(durations(entries).map((row) => row.route), ["/desk", "/chair", "/lamp"]);
  });

  test("half of an even number of requests", () => {
    const [row] = durations([40, 10, 30, 20].map((ms) => entry("/lamp", ms)));
    assert.equal(row.median, 20);
  });

  test("a long log is fast", () => {
    const entries = Array.from({ length: 40_000 }, (_, n) => entry(`/r${n % 2}`, 100 + ((n * 7919) % 900)));
    const began = cpuSeconds();
    const rows = durations(entries);
    assert.ok(cpuSeconds() - began < 0.5, "it took too long");
    assert.equal(rows[0].requests, 20_000);
  });
});
