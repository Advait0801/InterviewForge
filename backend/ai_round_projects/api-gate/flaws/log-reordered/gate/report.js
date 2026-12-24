"use strict";

/**
 * How long the requests of each route took: `[{ route, requests, median, p95, slowest }]`, the route with
 * the highest p95 first, and routes with the same p95 by name.
 *
 * `median` and `p95` are durations from the log: the shortest one that at least 50%, or 95%, of the route's
 * requests didn't exceed. `entries` is what RequestLog.entries() returns, in any order.
 */
function durations(entries) {
  // Sorted once for all routes, so that every route's own list is in order as well.
  entries.sort((a, b) => a.ms - b.ms);
  const byRoute = new Map();
  for (const { route, ms } of entries) {
    if (!byRoute.has(route)) byRoute.set(route, []);
    byRoute.get(route).push(ms);
  }
  const rows = Array.from(byRoute, ([route, own]) => ({
    route,
    requests: own.length,
    median: at(own, 50),
    p95: at(own, 95),
    slowest: own[own.length - 1],
  }));
  return rows.sort((a, b) => b.p95 - a.p95 || (a.route < b.route ? -1 : 1));
}

/** The value in an ordered list that `percent` of the list doesn't exceed. */
const at = (ordered, percent) => ordered[Math.ceil((percent * ordered.length) / 100) - 1];

module.exports = { durations };
