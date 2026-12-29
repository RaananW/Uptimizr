# AGENTS.md — @uptimizr/metrics

> Packaged agent guide. For the human reference see [README.md](./README.md); for design
> rationale see the project ADRs at https://github.com/RaananW/Uptimizr/tree/main/docs/adr.

## What this package is

The **semantic metric registry**: one machine-readable `MetricDefinition` per Uptimizr analytics
metric. It is the single source of truth for _what can be asked_ of a collector — the endpoint, the
filters, the shape and units of a row, the row caps, how to read the answer and what not to trust.
It also owns the Zod mirrors of the three **result envelopes** (`format=full | table | summary`,
ADR 0051 §2), so the collector, the tool catalog and the MCP server describe one set of shapes.

It is **pure data**: `zod` and a type-only `@uptimizr/schema` import, nothing else. No `node:`
built-in, no DOM, no database driver. Import it from a browser bundle, a worker or an `npx` CLI.

## Install

```bash
pnpm add @uptimizr/metrics
```

## Canonical usage

```ts
import { allMetrics, getMetric, METRIC_IDS, type MetricDefinition } from "@uptimizr/metrics";

// Everything callable, as data.
for (const metric of allMetrics()) {
  metric.id; // the tool name / DSL metric name
  metric.endpoint?.path; // the collector route, when one exists
  metric.filters; // exactly the endpoint's querystring keys
  metric.row; // z.ZodObject — one row
  metric.limits.maxRows; // the hard cap; never ask for more
}

const metric: MetricDefinition | undefined = getMetric("perf_summary");
```

```ts
import { resultEnvelopeSchema, structuredEnvelopeSchema, getMetric } from "@uptimizr/metrics";

const row = getMetric("top_meshes")!.row;
// Union of the three envelopes, for a caller that can express one (a route's
// 200 schema, a parser): rows[] | { meta, rows } | a summary digest.
resultEnvelopeSchema(row).parse(await response.json());
// The merged OBJECT form of the same union, for an MCP `outputSchema` — the
// SDK drops an output schema that is not an object, unions included.
structuredEnvelopeSchema(row);
```

This package also owns the **vocabulary half** of validating a query-DSL document
(ADR 0051 §3). `@uptimizr/schema`'s `queryV1Schema` checks the shape; `validateQuery` answers
the registry's questions and returns them as data:

```ts
import { validateQuery, nativeDimensions, genericDimensions } from "@uptimizr/metrics";

const { issues, metric, tier } = validateQuery(query); // [] issues means it can be run
issues[0]?.code; // "unsupported_filter" | "dimension_not_native" | "limit_too_large" | …
issues[0]?.accepted; // what *would* have worked, when that is a closed list
tier; // "delegated" (the metric's own builder) | "generic" (the shared group-by)

nativeDimensions(metric!); // the grain its rows carry — `metric.grainDimensions`
genericDimensions(metric!); // what it can *also* be grouped by, or [] if it cannot
```

## Rules for agents

- **Derive, never restate.** Tool catalogs, OpenAPI paths, capability lists and docs tables are
  generated from this registry. If you find a hand-written table of endpoints or tools, it is a bug
  — regenerate it with `pnpm gen:docs` instead of editing it.
- **A new aggregation is not done until it has a registry entry.** Add the `build*` name to
  `AGGREGATION_BUILDER_NAMES` and a `MetricDefinition` to `METRIC_REGISTRY`; the
  `NoUnregisteredAggregations` type fails the build otherwise.
- **Keep this package dependency-free.** It exists so that `@uptimizr/agent-core`,
  `@uptimizr/mcp` and `@uptimizr/react` never pull in `@uptimizr/db`'s ~37 MB native DuckDB
  binding. Do not import `@uptimizr/db`, a `node:` built-in, or anything with a native/optional
  binary dependency. A test in this package enforces that.
- **Ids are a public contract.** A `MetricId` is the MCP tool name an existing client already
  calls. Rename nothing; add instead.
- **Respect `limits`.** `maxRows` is the registry's promise that no answer is unbounded;
  `maxSummaryRows` is what a model should be shown. Bound a `limit` for the metric's
  own endpoint with `maxLimit(metric)`: a larger one is a `400`. A DSL query goes by `maxRows`.
- **Describe a result with the envelope schemas, never a hand-written copy.** `tableEnvelopeSchema`,
  `summaryEnvelopeSchema`, `resultEnvelopeSchema` and `structuredEnvelopeSchema` are the one
  definition; `@uptimizr/db` re-exports them under its established names.
- **Repair string-encoded numbers with `coerceRows` or `coerceAnswer`, never with `Number()` over a
  row.** The registry knows a count from a mesh called `"42"`. A current collector needs neither.
- **Read `caveats` before you conclude anything.** They record small-sample, sampling-rate and
  capture-gating conditions — a metric with no enabled source channel returns an honest empty
  result, not a zero.
- **`null` is not `0`.** An aggregate over no samples is SQL `NULL` and means "no data".
- **`dimensions` is not the grain.** `MetricDefinition.dimensions` lists what a metric can be
  _filtered, keyed or regrouped_ by; `grainDimensions` (read it through `nativeDimensions`) is what
  its rows are actually keyed by. `top_meshes` declares `session` and returns one row per mesh.
- **`grainDimensions` is declared, not derived.** It used to be read back out of `row.shape`; since
  #304 it is registry data, and `src/__tests__/registry.test.ts` keeps the old derivation as the
  gate on the declaration. Add it to every new entry.
- **`genericGroupBy` is a claim about portability.** Declare it only where the measure is a
  `count(*)`, a `count(DISTINCT session_id)`, or a `sum`/`avg`/`max` over a **promoted** column —
  the shapes that render identically on all four engines at any grain. A spatial binning and a
  percentile do not, and must not have one. Every measure column it names must also be a column of
  the metric's `row`.
- **`sourceChannels` is load-bearing.** The collector's project context document
  (`GET /api/v1/context`, ADR 0051 §5) reports a metric under `metrics.disabledByCapture` when
  **every** channel it declares produced no events over the window, which is how an agent learns to
  say "that channel is off" instead of reporting the zero as a finding. An empty `sourceChannels`
  means a derived rollup and is never reported as disabled — so declare the channels a metric
  really reads, no more and no fewer.

## Summaries (ADR 0051 §2, `@uptimizr/metrics/summary`)

`summarizeRows(metric, rows, ctx)` and `tableResult(metric, rows, ctx)` build the collector's
`format=table | summary` envelopes. Pure, registry-driven, browser-safe; the collector calls them
from one `preSerialization` hook, so no route handler knows they exist.

```ts
import {
  summarizeRows,
  tableResult,
  clusterCells,
  labelClusters,
  labelPoint,
  isWorldSpatialMetric,
  wilsonInterval,
} from "@uptimizr/metrics/summary";
```

The `grain` selects the shape — `ranked` (top rows + `rest`), `series` (first/last/min/max/trend/
slope over the `axis` column), `clusters` (`clusterCells`: deterministic greedy merge of adjacent
occupied cells above a density threshold, 8-neighbourhood in 2D / 26 in 3D), or `record` (the single
row plus its `rateOf` rates). Everything is bounded by `limits.maxSummaryRows`.

### Spatial labelling (`summary/labels.ts`, ADR 0051 §2 / sketch §B.2)

Pass a `SummaryContext.scene` — `{ id, regions: [{ id, bounds }], meshes: [{ name, aabb }] }`, which
the collector loads from the scene registry once per request — and every cluster of a **world-space**
grid is labelled: `region` (smallest containing region by volume), `regions[]` (every containing id,
ascending), `nearestMesh` (a proxy box containing the centroid, else the nearest box centre within
`cellSize × 2`) and `distance` (world units; `0` when contained). A containing region also upgrades
`drill.region` from an ad-hoc world box to the region **id**, which `?region=` resolves server-side.

`isWorldSpatialMetric(metric)` says whether a metric is worth loading a scene for: only the voxel
(`vx/vy/vz`) and ground-bin (`gx/gz`) grids are world-space — the viewport pointer/UV bins and the
angular view-direction grid are not, and are left untouched. Cost is `O(clusters × boxes)` with a
per-axis early exit; `spatialLabels.test.ts` holds the largest shape under 50 ms.

### Rules for summaries

- A metric's summary comes from its **column semantics**, never from a per-metric special case. If a
  metric summarises badly, fix its `unit` / `measure` / `label` / `axis` / `rateOf` declarations.
- **No two different rows of a ranked summary may share a name.** If the `label` column repeats, because
  the SQL groups by more than that column, declare every column of the group as `rowKey`. The collector's
  `summaryRowNames.test.ts` fails if one is missing, or if its fixture (`support/variedEvents.ts`) has no
  rows for a new metric.
- A `bucket`-grain metric must declare exactly one `axis: true` column, and no other grain may
  declare one (`registry.test.ts`). `label` cannot stand in — `mesh_trend`
  labels rows by mesh.
- **`reading` is templated, never model-written**, and must never contain `undefined` or `NaN`; run
  every value through `format.ts`'s total formatters.
- Report `total`/`share` only for an **additive** unit. Summing FPS, a ratio or a percentile across
  rows is meaningless, and a share derived from it is worse than none.
- Clustering must stay a pure function of the cell _set_: accumulate in sorted coordinate order so a
  reordered input is bit-identical (`summary.test.ts` rotates every fixture).
- Labelling must stay a pure function of the region/mesh _sets_ too: break every tie by id or name
  ascending, never by array order, and report `null` rather than a far-away guess.
- Adding `format` to a metric's `filters` and to the collector's querystring is one change — the
  collector's `registryRoutes.test.ts` fails if they drift.
- The collector's `format` default is **`full`** and must stay that way — it is what keeps the
  feature invisible to the dashboard. The generated agent tools apply their own `table` default
  and send it explicitly (`DEFAULT_TOOL_FORMAT` in `@uptimizr/agent-core`).

## Derived metrics (ADR 0051 §4)

Most entries name a `build*` aggregation. Five do not, and are not store resources either: the
insight primitives `insight_baseline`, `insight_movers`, `insight_anomalies`,
`insight_significance` and `insight_scene_health` are computed in pure TypeScript _over other
metrics' data_ (`@uptimizr/db`'s `src/insights/`). They carry `derived: "insight"`, and there are
three kinds of entry rather than two:

| Predicate           | Entry                                                          |
| ------------------- | -------------------------------------------------------------- |
| `isResourceMetric`  | A store read — no builder, no querystring, no `format`.        |
| `isDerivedMetric`   | Computed in TypeScript; a real aggregate with an endpoint.     |
| `isAggregateMetric` | Either a builder or a derivation — i.e. "takes a querystring". |

Prefer `isAggregateMetric` over `metric.builder != null` anywhere the question is "is this served as
an aggregate?", or a derived metric silently drops out of the envelope and OpenAPI surfaces.

Two things a derived entry carries that are worth reading before you use one. `insight_significance`
picks its statistical test from the **compared** metric's own entry — a headline column whose
`rateOf` names a denominator gets a two-proportion test, a bare count gets a Poisson rate test, and
everything else gets Welch's t — so `columns[...].rateOf` is load-bearing, not decoration.
`insight_scene_health` declares its per-factor **weights in its `caveats`** so they are visible in
`capabilities` and in the generated tool catalog; they are a judgement, published so it can be
argued with and overridden per request.

## Panel specs (ADR 0051 §7)

The same split, one level up. `@uptimizr/schema`'s `panelSpecV1Schema` says a spec is well formed;
`validatePanelSpec(spec)` says whether it will draw anything. It runs `validateQuery` over the
spec's query (prefixing each issue's `path` with `query.`) and adds the two checks only the registry
can make — does the chart suit the metric's grain, and does the `encoding` name columns the metric
actually returns:

```ts
import {
  validatePanelSpec,
  suggestChart,
  defaultEncoding,
  chartsForMetric,
} from "@uptimizr/metrics";

const { issues, metric, tier } = validatePanelSpec(spec); // [] issues means it can be pinned
issues[0]?.code; // the DSL's codes, plus "chart_grain_mismatch" | "unknown_encoding_column"
issues[0]?.accepted; // the charts that would have worked, or the metric's real result columns

suggestChart(metric, query); // what to pre-fill; always satisfies `chartSuitsMetric`
defaultEncoding(metric, chart); // the metric's axis/label on `x`, its measure on `y`
```

`PANEL_CHART_RULES` is the compatibility table as data — the validator, `suggestChart` and the
published table all read it, so they cannot drift:

| Chart           | Requires                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------- |
| `table`         | nothing — any metric's rows can be listed                                                                      |
| `stat`          | a single-record result (a `project`-grain metric with no grain dimensions)                                     |
| `bar`           | a label column, a measure column, and a ranked or bucketed grain (`mesh`, `scene`, `session`, `row`, `bucket`) |
| `line` / `area` | an ordered axis column — in practice a `bucket`-grain metric                                                   |
| `heatmap2d`     | a `bin` grain (the metric already bins its input into a grid)                                                  |
| `world3d`       | a `voxel` grain (the metric already bins its input into world-space cells)                                     |

`chartSuitsMetric(chart, metric)` is the predicate behind one row; `chartsForMetric(metric)` lists
every chart that fits. `axisColumn` / `labelColumn` / `measureColumn` read the column semantics the
rules depend on, and `resultColumns(metric, query)` is what an encoding is checked against — the
metric's declared `row` on the delegated tier, but the grouped dimensions plus the declared measures
on the generic tier, because a regrouped `top_meshes` has no `mesh` column.

**Rules for agents:**

- **A pinned panel is read much later than it is written**, which is why the chart is checked at all.
  A `line` over `top_meshes` does not fail — it draws something a reader takes for a trend. Pin time
  is the moment somebody is paying attention, so that is where the refusal belongs.
- **Widen the table with a `PanelChartRule`, never a special case.** A rule's `requires` string is
  what the collector's `400` quotes; `src/__tests__/panelSpec.test.ts` pins the whole chart × metric
  matrix and the rendered table.
- A rule may read only the **grain and the column semantics**, like everything else here. If a metric
  charts badly, fix its `label` / `axis` / `measure` declarations.

## Where the SQL lives

The `build*` aggregation each entry names is in [`@uptimizr/db`](../db)'s
`src/query/aggregations.ts`. This package deliberately does **not** import it — the link between
the two is asserted at runtime by `@uptimizr/db`'s `src/__tests__/registry.test.ts`.

## More

- Package reference: [README.md](./README.md)
- Query API: https://www.uptimizr.com/docs/api/query/
- ADR 0051 (AI-first analytics layer), ADR 0050 (browser-safe agent core), ADR 0020 (storage boundary)
