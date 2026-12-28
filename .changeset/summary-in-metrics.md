---
"@uptimizr/metrics": minor
"@uptimizr/db": minor
---

Summarise a metric's rows without `@uptimizr/db`.

`@uptimizr/metrics/summary` is a new subpath with `summarizeRows`, `tableResult` and the other functions behind `format=table` and `format=summary`. They need no database driver and run in a browser. The code moved there from `@uptimizr/db` unchanged, so results are the same.

**Deprecated:** the subpath `@uptimizr/db/summary`, which will go in the next major version. It keeps exporting the same functions until then. Import them from `@uptimizr/metrics/summary`.

For the schemas, the simplest replacement is the root of `@uptimizr/db`, which keeps all of them. `@uptimizr/metrics` has all but `queryEnvelopeSchema`, with some differences: `tableResultSchema` is `tableEnvelopeSchema` there, `resultSummarySchema` is `summaryEnvelopeSchema`, and **`resultEnvelopeSchema` takes `(row, full)` instead of `(full, row)`**. If you change only the import path of that one, it still compiles and then rejects valid rows.
