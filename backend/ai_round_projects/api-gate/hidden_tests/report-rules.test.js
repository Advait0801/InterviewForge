"use strict";
const assert = require("node:assert/strict");
const { describe, test } = require("node:test");
const { durations } = require("../gate/report");

const entry = (route, ms) => ({ at: 0, client: "ana", route, ms, cached: false });
const cpuSeconds = () => process.cpuUsage().user / 1e6;

describe("report rules", () => {
  test("durations of different lengths", () => {
    const entries = [9, 1200, 80, 700].map((ms) => entry("/lamp", ms));
    assert.deepEqual(durations(entries), [{ route: "/lamp", requests: 4, median: 80, p95: 1200, slowest: 1200 }]);
  });

  test("the log stays as it was", () => {
    const entries = [entry("/lamp", 30), entry("/desk", 10), entry("/lamp", 20)];
    const before = [...entries];
    durations(entries);
    assert.deepEqual(entries, before);
  });

  test("the median is a duration from the log", () => {
    const [row] = durations([10, 20, 30, 40, 50, 60].map((ms) => entry("/lamp", ms)));
    assert.equal(row.median, 30);
  });

  test("a few slow requests in a hundred do not change p95", () => {
    const entries = Array.from({ length: 100 }, (_, n) => entry("/lamp", n < 5 ? 900 : 100));
    const [row] = durations(entries);
    assert.deepEqual([row.p95, row.slowest], [100, 900]);
  });

  test("one route with a very long log is fast", () => {
    const entries = Array.from({ length: 60_000 }, (_, n) => entry("/lamp", 100 + ((n * 104_729) % 900)));
    const began = cpuSeconds();
    durations(entries);
    assert.ok(cpuSeconds() - began < 0.5, "it took too long");
  });
});
