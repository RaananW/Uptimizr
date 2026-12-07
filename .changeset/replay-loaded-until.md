---
"@uptimizr/replay": minor
---

`follow()` of `createCollectorSource` takes `loadedUntil`: the `ts` of the newest event you hold, if you loaded the session without `backfill()`. With `Infinity` it starts at the live tail and loads nothing older.
