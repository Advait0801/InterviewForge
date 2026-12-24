# API gate

Sits in front of a slow API: it answers from a cache when it can, limits how often each client may ask,
and keeps a log. Everything is in memory.

    gate/gate.js       the entry point: Gate
    gate/cache.js      Cache: answers that can be used again for a while
    gate/limiter.js    Limiter: how often a client may ask
    gate/log.js        RequestLog: what happened
    gate/report.js     how long requests took
    gate/errors.js     everything the library throws

## Rules

- Times are in milliseconds. The library never looks at the clock itself: it calls the `now` function it
  was given.
- An answer in the cache can be used for `ttlMs` after it was stored. Reading it doesn't make it last
  longer.
- The cache holds at most `maxEntries` answers. When a new one doesn't fit, the one that hasn't been used
  for the longest time makes room. Storing and reading both count as using.
- Any value can be stored, also `null`, `0`, `false` and `""`. Only `undefined` means that nothing is there.
- Reports only read the log. They never change it, or the order of its entries.

## Tests

    node --test
