"use strict";

/**
 * How long the requests of each route took: `[{ route, requests, median, p95, slowest }]`, the route with
 * the highest p95 first, and routes with the same p95 by name.
 *
 * `median` and `p95` are durations from the log: the shortest one that at least 50%, or 95%, of the route's
 * requests didn't exceed. `entries` is what RequestLog.entries() returns, in any order.
 */
function durations(entries) {
  const routes = [...new Set(entries.map((entry) => entry.route))];
  const rows = routes.map((route) => {
    const own = entries.filter((entry) => entry.route === route).map((entry) => entry.ms);
    return {
      route,
      requests: own.length,
      median: percentile(own, 50),
      p95: percentile(own, 95),
      slowest: own.reduce((a, b) => Math.max(a, b)),
    };
  });
  return rows.sort((a, b) => b.p95 - a.p95 || (a.route < b.route ? -1 : 1));
}

/** The shortest duration that at least `percent` of them don't exceed. */
function percentile(values, percent) {
  let best = Infinity;
  for (const candidate of values) {
    const covered = values.filter((value) => value <= candidate).length;
    if (covered * 100 >= percent * values.length && candidate < best) best = candidate;
  }
  return best;
}

module.exports = { durations };
