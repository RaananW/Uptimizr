---
"@uptimizr/metrics": minor
"@uptimizr/db": minor
---

Summarise a metric's rows without `@uptimizr/db`.

`@uptimizr/metrics/summary` is a new subpath with `summarizeRows`, `tableResult` and the other functions behind `format=table` and `format=summary`. They need no database driver and run in a browser. The code moved there from `@uptimizr/db` unchanged, so results are the same.

**Deprecated:** the subpath `@uptimizr/db/summary`, which will go in the next major version. It keeps exporting the same functions until then. Import them from `@uptimizr/metrics/summary`, and the schemas from `@uptimizr/metrics`.
