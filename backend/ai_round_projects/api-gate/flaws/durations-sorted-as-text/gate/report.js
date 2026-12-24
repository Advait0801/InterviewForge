"use strict";

/**
 * How long the requests of each route took: `[{ route, requests, median, p95, slowest }]`, the route with
 * the highest p95 first, and routes with the same p95 by name.
 *
 * `median` and `p95` are durations from the log: the shortest one that at least 50%, or 95%, of the route's
 * requests didn't exceed. `entries` is what RequestLog.entries() returns, in any order.
 */
function durations(entries) {
  const byRoute = new Map();
  for (const { route, ms } of entries) {
    const own = byRoute.get(route);
    if (own) own.push(ms);
    else byRoute.set(route, [ms]);
  }
  const rows = [];
  for (const [route, own] of byRoute) {
    own.sort();
    rows.push({ route, requests: own.length, median: percentile(own, 50), p95: percentile(own, 95), slowest: own[own.length - 1] });
  }
  return rows.sort((a, b) => b.p95 - a.p95 || (a.route < b.route ? -1 : 1));
}

/** With the values in order, the one that `percent` of them are up to. */
function percentile(ordered, percent) {
  const covered = Math.ceil((ordered.length * percent) / 100);
  return ordered[covered - 1];
}

module.exports = { durations };
