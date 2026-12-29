# @uptimizr/metrics

> Uptimizr: analytics for 3D scenes on the web, like web analytics but for 3D applications.
>
> [Live demo](https://demo.uptimizr.com) · [Docs](https://www.uptimizr.com/docs/api/query/) · [GitHub](https://github.com/RaananW/Uptimizr)

> The **semantic metric registry** for Uptimizr: one machine-readable definition per analytics
> metric — what it measures, the collector endpoint that serves it, the filters it accepts, the
> Zod schema of one row, per-column units and semantics, row limits, how to read the result and
> what not to trust.

Everything that used to restate the query surface by hand is **derived** from this package: the
agent tool catalog in [`@uptimizr/agent-core`](../agent-core), the `uptimizr://capabilities`
resource and tool output schemas in [`@uptimizr/mcp`](../mcp) — which describe a row **and** the
`format=full | table | summary` result envelopes this package also defines (ADR 0051 §2) — the
collector's
`GET /api/v1/openapi.json` document, and the endpoint/tool tables in the docs. Coverage therefore
cannot drift: CI fails when an aggregation has no registry entry, when a row schema does not match
real query output, or when an endpoint's querystring keys diverge from its declared filters.

**Dependency-free and browser-safe.** The only runtime dependencies are `zod` and
`@uptimizr/schema` (imported type-only). No `node:` built-in, no DOM, no database driver — so a
browser bundle, an `npx` MCP client or an edge function can read the registry without pulling in
[`@uptimizr/db`](../db) and its ~37 MB `@duckdb/node-api` native binding.

## Install

```bash
pnpm add @uptimizr/metrics
```

## Quick start

```ts
import { allMetrics, getMetric, METRIC_IDS } from "@uptimizr/metrics";

METRIC_IDS.length; // 78 metrics (70 aggregations + 5 insight derivations + 3 store resources)

const metric = getMetric("top_meshes");
metric?.title; // "Most-interacted meshes"
metric?.endpoint?.path; // "/api/v1/meshes/top"
metric?.filters; // ["since", "until", "bins", "limit", "session", "format"]
metric?.row; // z.ZodObject — the shape of one row
metric?.columns.count?.unit; // "count"
metric?.limits.maxRows; // the hard cap no consumer may exceed

// Everything an agent may call, grouped the way the docs group it:
const byCategory = Object.groupBy(allMetrics(), (m) => m.category);
```

## What a `MetricDefinition` carries

| Field                   | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                    | Stable snake_case id. Also the DSL metric name and the **agent tool name**.                                                                                                                                                                                                                                                                                                                                                                       |
| `title`, `description`  | Agent-facing prose: what it measures and what one row is.                                                                                                                                                                                                                                                                                                                                                                                         |
| `builder`               | The `build*` aggregation in `@uptimizr/db` that computes it. Absent for the three **resource** entries (`session_meta`, `session_narrative`, `scene_representation`), which are store reads, and for the five `derived: "insight"` entries, which are computed in TypeScript.                                                                                                                                                                     |
| `endpoint`              | `{ method, path, pathParams }` — the canned collector route, when one exists.                                                                                                                                                                                                                                                                                                                                                                     |
| `grain`                 | What one row represents (`project`, `scene`, `session`, `mesh`, `bin`, `voxel`, `bucket`, `row`).                                                                                                                                                                                                                                                                                                                                                 |
| `dimensions`            | The `DimensionId`s it can be filtered, keyed or regrouped by — `grainDimensions` is what its rows are actually keyed by. Closed vocabulary.                                                                                                                                                                                                                                                                                                       |
| `filters`               | The `FilterId`s the endpoint accepts — exactly its Zod querystring keys.                                                                                                                                                                                                                                                                                                                                                                          |
| `row`                   | `z.ZodObject` for one row: the source for OpenAPI, tool output schemas (wrapped in the result envelopes below) and numeric coercion.                                                                                                                                                                                                                                                                                                              |
| `columns`               | Per-column `{ description, unit, measure, label, rateOf }`.                                                                                                                                                                                                                                                                                                                                                                                       |
| `rowKey`                | The columns that together tell one row from another, where the `label` column alone doesn't. A summary names its rows by them.                                                                                                                                                                                                                                                                                                                    |
| `limits`                | `{ maxRows, maxSummaryRows, maxLimit?, defaultLimit? }` — no consumer can ask for an unbounded payload. Size a `limit` for the metric's own endpoint with `maxLimit(metric)`; a DSL query goes by `maxRows`. `rowCap(metric, { limit, tier })` is the cap of one request, `undefined` when nothing cuts the result. Two metrics count differently: `insight_movers` applies its `limit` per group, and `session_narrative` stops at `maxEntries`. |
| `interpretation`        | How to read the result.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `caveats`               | Small-sample, capture-gating and sampling-rate warnings.                                                                                                                                                                                                                                                                                                                                                                                          |
| `sourceChannels`        | The `EventType` capture channels that feed it (ADR 0012).                                                                                                                                                                                                                                                                                                                                                                                         |
| `related`, `comparable` | Metrics worth reading alongside; comparison semantics for deltas.                                                                                                                                                                                                                                                                                                                                                                                 |
| `category`              | Grouping used by the docs, the capabilities resource and the health score.                                                                                                                                                                                                                                                                                                                                                                        |

## Exports

**Data**

- `METRIC_REGISTRY` — the registry object, each entry's literal `builder` preserved.
- `METRIC_IDS` — every id, in declaration order.
- `FILTER_TARGETS` — every request parameter and the option field it drives.
- `DIMENSION_COLUMNS` — where each group-by dimension reads from in the event model.
- `AGGREGATION_BUILDER_NAMES` — every `build*` aggregation name `@uptimizr/db` exports.

**Helpers**

- `allMetrics()`, `getMetric(id)`, `isMetricId(value)`
- `metricForBuilder(builder)`, and the entry-kind predicates `isResourceMetric(metric)`,
  `isDerivedMetric(metric)`, `isAggregateMetric(metric)`
- `validateQuery(query)`, `nativeDimensions(metric)`, `genericDimensions(metric)`,
  `queryTier(metric, query)` — the query-DSL vocabulary checks (ADR 0051 §3)

**Result envelopes** (ADR 0051 §2)

The Zod mirrors of `format=full | table | summary`. They live here, next to the row schemas they
wrap, because the collector (`@uptimizr/db`, which re-exports them from `@uptimizr/db/summary`
under its own names), the generated tool catalog and the MCP server all need them and none of
those may depend on the others. The summariser that _builds_ an envelope is on
its own subpath, see [Summaries](#summaries).

- `resultFormatSchema` — the `full | table | summary` enum.
- `tableEnvelopeSchema(row)` — `{ meta, rows }`; `tableMetaSchema` — the `meta` block alone.
- `summaryEnvelopeSchema` — the four grain-driven digests, discriminated on `kind`.
- `resultEnvelopeSchema(row, full?)` — the union of the three, for a caller that can express one
  (a route's 200 response schema, a parser). `full` defaults to an array of `row`.
- `structuredEnvelopeSchema(row)` — the same union merged into **one loose object**, every key
  optional. An MCP `outputSchema` must be an object schema: the SDK drops anything else, a
  top-level union included, and then advertises no schema at all.
- `comparisonResultSchema`, `moversSummarySchema`, `queryPlanSchema` — what only the query DSL
  answers with: `compare`, `compare` with `format=summary`, and `explain`.

**Numbers that arrive as strings** (ADR 0051 §2)

A collector sends numbers. Should one send some of them as strings, as a database driver can, the
registry knows which are numbers:

- `coerceRows(metric, rows)` — the rows of one metric. Every store in `@uptimizr/db` uses it too.
- `coerceAnswer(metric, answer)` — whatever shape the collector answered in: rows, one record, a
  `table` or `summary` envelope, a comparison, a plan. The agent tools use it.

```ts
coerceRows("top_meshes", [{ mesh: "42", count: "12" }]); // [{ mesh: "42", count: 12 }]
```

Only a column the registry declares a number is parsed, and only from a plain decimal. Names that
look like numbers, `null`, unknown columns and integers beyond the safe range stay as they are.
Neither function logs, throws or changes its input, and both return the input itself when there is
nothing to repair.

**Types**

`MetricDefinition`, `MetricId`, `MetricRegistry`, `MetricEndpoint`, `MetricGrain`,
`MetricCategory`, `MetricComparison`, `ColumnSemantics`, `ColumnUnit`, `DimensionId`, `FilterId`,
`FilterTarget`, `FilterOptionInterface`, `AggregationBuilderName`, `UnregisteredAggregation`,
`NoUnregisteredAggregations`.

## Summaries

The registry knows enough about a metric to **summarise** it, so `@uptimizr/metrics/summary` builds
the collector's `format=table | summary` envelopes from a metric's rows. Pure functions with no store
and no I/O, on a subpath of their own: a bundle that only uses the registry doesn't contain them, and
one that uses them grows by about 6 KB gzipped.

```ts
import { summarizeRows, tableResult, clusterCells } from "@uptimizr/metrics/summary";

tableResult("top_meshes", rows, { range, filters, limit });
// { meta: { metric, range, filters, sampleSize, rows, truncated, limits }, rows }

summarizeRows("top_meshes", rows, { range, filters });
// { kind: "ranked", total, measure, top: [{ label, value, share, … }], rest, reading, caveats, … }
```

The metric's `grain` picks the shape: `ranked` top rows for a leaderboard, a `series`
(first/last/min/max/trend/slope over the column flagged `axis`) for a time bucket, merged `clusters`
for a `bin`/`voxel` grid (`clusterCells` — a deterministic greedy merge of adjacent occupied cells
above a density threshold, 8-neighbourhood in 2D and 26 in 3D), and the `record` itself plus its
`rateOf` rates for a single-row metric. Everything is capped at `limits.maxSummaryRows`.

Two invariants worth knowing before extending it:

- **`reading` is templated, not generated.** It is assembled from `ColumnSemantics` alone, so the
  same rows always produce the same sentence. Every number goes through total formatters — a
  `reading` containing `undefined` or `NaN` is a test failure.
- **Shares are only claimed where they are true.** `total`, `share` and the Wilson `confidence` note
  appear only when the measure's unit is additive; an FPS or ratio measure reports `null` and says
  so in the `reading` rather than summing values that cannot be summed.

The subpath also exports what a comparison in `@uptimizr/db` shares with a summary: `columnsOf`,
`measureColumn`, `labelColumn`, `axisColumn` and `numberAt` to read a metric, `formatNumber` and
`formatShare` to print, and `groupLabel`, `regroupedBy` and `titleOf` to name what a query grouped by.
The three `*Column` functions return `[name, semantics]`; those of the same name in the package root
return the name alone. `axisColumn` here falls back to the label column.

## Adding a metric

A new aggregation is **not done until it has a registry entry**. The loop:

1. Add the `build*` aggregation in `@uptimizr/db`'s `src/query/aggregations.ts`.
2. Add its name to `AGGREGATION_BUILDER_NAMES` here, and a `MetricDefinition` to
   `METRIC_REGISTRY` keyed by the new `MetricId`.
3. Serve it from the collector and run `pnpm gen:docs` — the docs, MCP and agent tables regenerate
   themselves.

Four gates keep that honest:

- `NoUnregisteredAggregations` **fails to compile** when a declared builder has no entry.
- This package's `src/__tests__/registry.test.ts` checks coverage and internal consistency.
- `@uptimizr/db`'s `src/__tests__/registry.test.ts` asserts at runtime that
  `AGGREGATION_BUILDER_NAMES` is exactly the set of `build*` exports, and that every `row` schema
  parses the rows the aggregation really produces (run against DuckDB over the parity fixtures,
  and again with every number string-encoded — the shape ClickHouse returns over HTTP).
- The collector's `registryRoutes.test.ts` asserts each entry's endpoint and filters match the Zod
  querystring that actually serves it.

## Why this is its own package

`@uptimizr/db` owns the SQL builders, the dialects and the DuckDB store, so it depends on
`@duckdb/node-api` — a ~37 MB native binding. The registry is pure data, and its consumers
(`@uptimizr/agent-core`, `@uptimizr/mcp`, `@uptimizr/react`) run in a browser or over `npx`, where
a database driver is dead weight they can never use. Splitting the registry out means
`npm i @uptimizr/react` and `npx @uptimizr/mcp` never download one. See ADR 0051 §1 and ADR 0050.

## Links

- [Agent guide](./AGENTS.md)
- [Query API reference](https://www.uptimizr.com/docs/api/query/)
- [ADR 0051 — AI-first analytics layer](https://github.com/RaananW/Uptimizr/blob/main/docs/adr/0051-ai-first-analytics-layer.md)

## License

Apache-2.0
