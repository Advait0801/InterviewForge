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
    if (!byRoute.has(route)) byRoute.set(route, []);
    byRoute.get(route).push(ms);
  }
  const rows = [...byRoute].map(([route, own]) => {
    own.sort((a, b) => a - b);
    return {
      route,
      requests: own.length,
      median: percentile(own, 50),
      p95: percentile(own, 95),
      slowest: own[own.length - 1],
    };
  });
  return rows.sort((a, b) => b.p95 - a.p95 || (a.route < b.route ? -1 : 1));
}

/** The shortest duration that at least `percent` of them don't exceed. `sorted` has the shortest first. */
function percentile(sorted, percent) {
  return sorted[Math.ceil((percent * sorted.length) / 100) - 1];
}

module.exports = { durations };
