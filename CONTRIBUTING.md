# Contributing to Uptimizr

Thanks for your interest in contributing! This guide covers the essentials. For deeper context,
read the [architecture overview](./docs/architecture/overview.md) and the
[ADRs](./docs/adr).

## Prerequisites

- **Node.js 22** (see `.nvmrc` — `nvm use`)
- **pnpm 11** (`corepack enable` or install per pnpm docs)
- **Docker** — _optional_. The OSS default store is a single DuckDB file, so local development
  needs **no Docker**. Docker is only required for the optional stores (ClickHouse, Postgres and
  SQL Server). See [ADR 0020](./docs/adr/0020-open-core-storage-boundary.md).

Windows, macOS and Linux are all supported for development — the package scripts are
cross-platform, so `cmd.exe` and PowerShell work with no extra setup. Two things still assume a
POSIX shell: the `bash` snippets below (`cp` is `copy` in `cmd.exe`), and `pnpm scrub-gate`, a
maintainer-side leak check that shells out to `bash` — Git for Windows provides one, and CI runs
that gate on Linux either way.

## Setup

```bash
pnpm install
pnpm build               # build all packages once
cp .env.example .env     # adjust as needed
pnpm db:setup            # migrate the DuckDB store + seed a demo project + API key
```

`pnpm db:setup` writes the seeded project ids and `utk_...` API keys into your `.env`
(`VITE_PROJECT_ID`, `VITE_API_KEY`, `NEXT_PUBLIC_API_KEY`, and the walkable pair) and prints each
key once. To reset the store, delete the `.duckdb` file (default `./data/uptimizr.duckdb`) and
re-run `pnpm db:setup`.

## Run the local stack (no Docker)

```bash
pnpm dev:stack           # collector + dashboard + playground together
```

Or start pieces individually: `pnpm dev:collector`, `pnpm dev:dashboard`, `pnpm dev:playground`.
Interact with the playground scene to generate events and confirm they appear in the dashboard.

> **Single-writer constraint:** DuckDB is an embedded, single-writer store — run only one
> collector against a given `.duckdb` file at a time.
>
> **Optional stores:** ClickHouse, Postgres and SQL Server back the optional `COLLECTOR_STORE`
> values. Start them with `pnpm stack:up` (and `pnpm stack:down` to tear down) only if you opt into
> one.

## Common commands

All tasks run through Turborepo from the repo root:

```bash
pnpm build       # build all packages
pnpm dev         # run dev tasks (watch)
pnpm lint        # eslint
pnpm typecheck   # type-check every package, its tests included (see below)
pnpm test        # unit/integration tests
pnpm test:e2e    # Playwright end-to-end tests (playground → collector → dashboard/replay)
E2E_MATRIX=full pnpm test:e2e  # …with the interaction matrix over every engine and scene
pnpm test:e2e:demo  # Playwright smoke tests of the built in-browser demo (after pnpm build)
pnpm format      # prettier --write
pnpm gen:docs    # re-render the generated metric tables (see below)
pnpm site:links:check  # internal links and anchors of the built site and docs (after pnpm build)
```

CI runs the playground E2E suite as two parallel shards, plus the demo smoke tests. The nightly
workflow (`.github/workflows/nightly.yml`) runs the same suite with `E2E_MATRIX=full`, and the ClickHouse
store tests against the newest ClickHouse release. It can be started by hand from the Actions tab.

The suite runs on DuckDB and needs no services. To run it on another store, set `COLLECTOR_STORE` and
the store's address, as described in the
[playground's README](./examples/playground/README.md#run-it-on-postgres-clickhouse-or-sql-server).
A separate workflow (`.github/workflows/e2e-stores.yml`) does so for Postgres, ClickHouse and SQL Server
every night, on demand, and on pull requests that change one of those stores. It is not a required check.

### Tests are type-checked too

Vitest and Playwright run TypeScript without checking its types, so `pnpm typecheck` does that for
the tests. A package that builds with `tsc` has two configs, and its `typecheck` script runs both:

- `tsconfig.json` covers the source that ships and leaves the tests out. The build uses it, so tests
  stay out of `dist`, and a browser package that uses a Node global by mistake fails here.
- `tsconfig.test.json` covers the source and the tests, test helpers and `vitest.config.ts`, with
  Node's types. It never emits.

`pnpm typecheck:coverage:check` fails when a package has a TypeScript file that `typecheck` doesn't
cover, or when its build would emit tests. For a new package, copy `tsconfig.test.json` and the
`typecheck` script from `oss/packages/schema`.

### Generated metric tables — don't edit them by hand

The collector's read endpoints and the agent tool catalog are declared once, in the **semantic
metric registry** (`oss/packages/metrics/src/registry.ts`, ADR 0051). Several docs are rendered
from it by `scripts/gen-registry-docs.mjs`:

- the §"Query (read)" endpoint table in `docs/integration.md`;
- the docs-site query reference (`oss/apps/docs/src/content/docs/api/query.mdx`);
- the docs-site tool and skill tables (`guides/mcp.md`, `guides/agents.mdx`, `deploy/collector.mdx`
  under `oss/apps/docs/src/content/docs/`);
- the tool tables in `oss/packages/mcp/` and `oss/packages/agent-core/`
  (`README.md`, `AGENTS.md`, `llms.txt`).

Only the text between the `generated:<block>:start` / `:end` markers is replaced — the prose around
each table is hand-written and stays. After changing the registry run:

```bash
pnpm --filter @uptimizr/mcp... build   # the generator reads the built registry + agent-core
pnpm gen:docs                          # re-render, then commit the result
```

`pnpm gen:docs:check` is the staleness gate; CI runs it after `pnpm build` and fails when a
committed table has drifted from the registry. The same registry also drives
`GET /api/v1/openapi.json` and the MCP `uptimizr://capabilities` resource, which are generated at
runtime and need no commit step.

## Monorepo boundaries (important)

- **`oss/`** is Apache-2.0 and self-contained. Storage details stay behind the `@uptimizr/db`
  contracts so the store stays swappable. See
  [ADR 0004](./docs/adr/0004-monorepo-separation.md).
- Event shapes are defined **once** in `@uptimizr/schema` (Zod). Do not redefine event types
  elsewhere — import them.
- Keep business logic in framework-agnostic packages so backends (Fastify now, possibly Hono at
  the edge later) stay thin.

## Conventions

- **TypeScript strict** everywhere; no `any` without justification.
- **Validation at boundaries** — validate external input with Zod at the system edge, not deep
  inside.
- **Privacy first** — never introduce client-side persistent identifiers or collect PII by
  default (see [ADR 0003](./docs/adr/0003-privacy-model.md)).
- **Conventional Commits** for messages (e.g. `feat(schema): add camera_sample event`).
- **Cross-platform `package.json` scripts** — no `rm -rf`, `cp -r` or `VAR=value` prefixes, which
  break under `cmd.exe`. Use `rimraf`, `cross-env`, or a small Node script under `scripts/`.
- **Document decisions** — significant choices get a new ADR (copy `docs/adr/template.md`).

## Dependencies & licenses

The published `@uptimizr/*` packages are Apache-2.0, so the dependency tree must stay
redistribution-compatible.

- **Acceptable licenses** for any dependency: permissive (MIT, ISC, BSD-2-Clause, BSD-3-Clause,
  Apache-2.0, 0BSD, BlueOak-1.0.0, CC0, Unlicense, Python-2.0). Weak / file-level copyleft (LGPL,
  MPL-2.0) is acceptable **only** as an unmodified, transitive build- or app-runtime dependency
  that is **never bundled into a published `@uptimizr/*` tarball**.
- **Not acceptable** anywhere in a published package's dependency tree: strong copyleft (GPL, AGPL)
  and source-available licenses (SSPL, BUSL). Flag these in review.
- **Security:** keep `pnpm audit` free of **high/critical** advisories in production dependencies
  before a release. Patch advisories in transitive (build/dev) deps via `overrides` in
  `pnpm-workspace.yaml`, with a comment linking the advisory; revisit when the parent ships a fix.
  CI runs `pnpm audit --prod --audit-level=high`, and a self-hosted Renovate opens a grouped update PR
  every Sunday, security fixes included. Its PRs skip the changeset
  check; add one by hand if an update changes a published package's dependency range.

## Pull requests

1. Branch from `main`.
2. Ensure `pnpm lint typecheck build test` pass locally.
3. Update or add docs/ADRs when behavior or decisions change. Any new feature, option, event, or
   endpoint must reach the public docs site (`oss/apps/docs`) and the integration/API reference
   (`docs/integration.md`) in the same PR — a feature isn't done until it's documented.
4. Major / user-visible features also need a **Playwright E2E** under `examples/playground/e2e/`
   that drives the real browser → SDK → collector → dashboard/replay round trip.
5. Every PR needs a changeset; CI fails without one. Run `pnpm changeset` if your change touches a
   publishable `@uptimizr/*` package, or `pnpm changeset --empty` if nothing is released, and commit
   the generated `.changeset/*.md` file — see [Releases & changelog](#releases--changelog).
6. A user-visible change also needs a **blog note**: a small file in `.blog-notes/` that links the docs
   page and says in one or two sentences what users can do now. See
   [`.blog-notes/README.md`](./.blog-notes/README.md) for the format and when to skip it, and run
   `pnpm blog:notes:check`.
7. Keep PRs focused; describe the change and link related issues.

### AI-assisted contributions

We welcome AI-assisted work. **For transparency, if your contribution was authored primarily by an
AI agent — with little or no human review of the generated code — please say so in the PR
description** (e.g. "This PR was generated by an AI agent"). This helps reviewers calibrate the
level of scrutiny. You remain responsible for everything you submit: make sure it builds, passes
`pnpm lint typecheck build test`, and meets the conventions above.

## Adding things

- **A new event type?** Start in `@uptimizr/schema`, then thread it through `sdk-core`, the
  Babylon adapter, the collector, and replay. (A guided skill exists under `.github/skills`.)
- **A new 3D engine connector?** Mirror `@uptimizr/babylon` as a sibling package depending only
  on `@uptimizr/sdk-core` + `@uptimizr/schema`.
- **A new aggregation/metric?** Give it a registry entry in `@uptimizr/metrics` (the agent tool
  catalog, OpenAPI and docs are generated from it) **and** an evaluation case — see below.

## Agent evaluation

The analytics agent's read-tool catalog is generated from the metric registry, so every new metric
becomes a tool an agent can call. `@uptimizr/agent-eval` (private, `oss/packages/agent-eval`)
measures whether the agent then uses those tools correctly: a bank of 85 questions in
`cases/*.yaml`, asked against the seeded parity fixtures through the real collector, scored on tool
selection, argument correctness and answer accuracy (ADR 0051 §8).

```bash
pnpm --filter @uptimizr/agent-eval test        # scoring suites, the bank, the coverage rule
pnpm --filter @uptimizr/agent-eval run eval    # the deterministic run CI gates on — no key needed
```

Two things to know when you touch the agent surface:

- **A new metric must come with a case.** The coverage test fails when a served metric is neither
  named by a case's `expectedTools` nor listed in `eval/uncovered.json` with a reason. Derive the
  expected figures rather than computing them by hand:
  `pnpm --filter @uptimizr/agent-eval run derive <metric>`.
- **Expected numbers come from the aggregation, not from you.** The scripted provider answers from
  what the collector actually returned, so a case whose expectation does not follow from the data
  fails in CI.

The eval runs on PRs that touch `agent-core`, `agent-eval`, `mcp`, `db/src/query` or
`react/src/assistant` (`.github/workflows/agent-eval.yml`). A second leg runs a real hosted model
when the `UPTIMIZR_EVAL_API_KEY` repository secret is configured, and compares the pass rate to the
committed baseline; without the secret it posts a notice and passes rather than reporting a
measurement nobody made. See `oss/packages/agent-eval/README.md` for the full picture.

## Releases & changelog

Uptimizr publishes the public `@uptimizr/*` packages to npm with
[Changesets](https://github.com/changesets/changesets). Versions are **declared per change**, not
bumped by hand, and publishing is **reviewer-gated**: nothing reaches npm until a reviewer approves
the release on the protected `npm-production` environment.

### Contributors: add a changeset to your PR

Every PR must include a changeset, or the `Changeset present` CI job fails:

```bash
pnpm changeset          # the change touches a publishable package
pnpm changeset --empty  # nothing is released (docs, CI, examples, private apps)
```

For a real changeset, pick the affected packages and a bump level for each, then write a one-line
summary (it becomes the changelog entry). Commit the generated `.changeset/*.md` file with your PR.
Choose the level by [Semantic Versioning](https://semver.org):

| Level     | When                                                                                        | Example                                           |
| --------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| **patch** | Backward-compatible bug fix, perf, internal/docs change — no public API change              | Fix a wrong heatmap coordinate                    |
| **minor** | Backward-compatible new feature, option, event, or export — existing code keeps working     | Add a new event type or optional config           |
| **major** | Breaking change — removed/renamed export, changed signature, changed event shape or default | Rename a public function; change a required field |

Rules specific to this monorepo:

- **`@uptimizr/schema` is the contract.** Any change to an event shape is a **major** for `schema`
  and ripples to every SDK that imports it ("events live once").
- You don't write a changeset for packages that only need an internal-dependency bump — the release
  config bumps those as a `patch` automatically (`updateInternalDependencies: "patch"`).
- Private packages (the demo, the docs and marketing sites, the examples, `agent-eval`) get
  versions and changelog entries but are never published (`privatePackages: { version: true, tag: false }`). A changeset may name one.
- `pnpm changeset:check` (run in CI) fails if a changeset names a package that `changeset version`
  would not bump. Such a changeset is never consumed, and the Release workflow publishes nothing
  while one is pending.

The summary lines you write are aggregated into each package's `CHANGELOG.md` at release time, so
keep them accurate and user-facing.

### Maintainers: cut a release

Versioning and publishing are two workflows, decoupled:

1. **Version PR.** While changesets are pending on `main`,
   [`.github/workflows/version-pr.yml`](./.github/workflows/version-pr.yml) keeps a
   `chore(release): version packages` PR open with the version bumps, regenerated changelogs and
   consumed changesets. It never publishes.
2. **Merge it.** The **Release** workflow
   ([`.github/workflows/release.yml`](./.github/workflows/release.yml)) runs on every push to
   `main`. Its `decide` job skips publishing while changesets are pending, and otherwise only
   proceeds when a package version is not on npm yet, so an ordinary feature merge requests no
   approval.
3. **Approve.** The `publish` job requests the protected **`npm-production`** environment and
   **waits for a required reviewer to approve**. It then lints, typechecks, builds, tests and runs
   the scrub gate, publishes with `pnpm publish` via **npm Trusted Publishing (OIDC)** — pnpm
   exchanges the GitHub `id-token` for a short-lived npm token, so there is no long-lived secret —
   and pushes the git tags.

To preview the publish set, trigger the Release workflow manually with `dry-run: true` (the
default). It builds and runs `pnpm --recursive --filter='!create-uptimizr' publish --dry-run
--no-git-checks`. No approval, no token, no registry writes.

Protections in effect:

- **`decide` gate** — the publish job only runs for a commit with no pending changesets and a
  version missing from npm, and a manual dispatch defaults to a dry run.
- **`npm-production` environment** — required reviewer approval gates the OIDC publish so no other
  job or workflow (including dry runs) can publish.
- **npm Trusted Publishing + provenance (OIDC)** — `id-token: write` + `NPM_CONFIG_PROVENANCE`
  authenticate the publish and sign each artifact, linking it to the exact commit and workflow run.
  No `NPM_TOKEN` secret is stored or rotated.
- **Conventional Commits** still apply to commit messages (`feat:`, `fix:`, `docs:` …); they keep
  history readable, but the **changeset files**, not the commit history, drive the published
  versions and changelogs.

Tagged GitHub releases summarize user-facing changes and link the relevant ADRs.

### The MCP Registry listing

`@uptimizr/mcp` is listed on the official [MCP Registry](https://registry.modelcontextprotocol.io)
as `io.github.RaananW/uptimizr`, from [`oss/packages/mcp/server.json`](./oss/packages/mcp/server.json).
[`scripts/mcp-registry-publish.mjs`](./scripts/mcp-registry-publish.mjs) publishes it.

- **After every release** that includes `@uptimizr/mcp`, the `publish` job runs it once the tags
  are pushed. It waits until npm serves the new version (up to about 15 minutes), writes that
  version into `server.json` on the runner, downloads the pinned `mcp-publisher` (checking its
  SHA-256), logs in with GitHub OIDC (`id-token: write`, no stored secret) and publishes. Any
  problem shows as a warning on the run. It never fails the release.
- **By hand**, run the Release workflow with `dry-run` off and `publish MCP to registry now` on. A
  job behind the same `npm-production` approval lists the version that is already on npm, and
  publishes nothing to npm. A run with `dry-run` on lists nothing.

Keep `server.json`'s `name` equal to `mcpName` in the package's `package.json`, and its package
entry `@uptimizr/mcp`: the registry checks `mcpName` on npm, and a test in `@uptimizr/mcp` fails when
they drift. The `version` fields in `server.json` are placeholders that the release overwrites. To
move `mcp-publisher` to a newer release, change its version and SHA-256 at the top of the script.

### New packages: one-time bootstrap before automated releases

Automated releases authenticate with **npm Trusted Publishing (OIDC)**, which can only publish to a
package that **already exists** and has a trusted publisher configured. A brand-new `@uptimizr/*`
package therefore needs a one-time bootstrap **before** its first automated release:

1. **Publish the first version manually**, from an account with publish rights to the `@uptimizr`
   scope:
   ```bash
   pnpm --filter @uptimizr/<new-pkg> build
   pnpm --filter @uptimizr/<new-pkg> publish --no-git-checks
   ```
2. **Configure its trusted publisher** on npmjs.com so CI can take over every release after this:
   - Open `https://www.npmjs.com/package/@uptimizr/<new-pkg>/access` → **Settings → Trusted
     Publisher** (the admin page lives at `/access`; requires an owner session with 2FA completed).
   - Provider **GitHub Actions**, Organization or user **RaananW**, Repository **Uptimizr**,
     Workflow filename **`release.yml`**, Environment **`npm-production`**, Allowed actions
     **`npm publish`**. Save.

Until both steps are done, the automated release will 404 on that package (OIDC can't create it) and
abort the whole batch. Existing packages already have trusted publishers configured, so version
bumps need no manual step.

### `create-uptimizr` is published manually (not via Changesets)

`create-uptimizr` is the only published package that is **excluded from the automated release**.
It's listed under `ignore` in [`.changeset/config.json`](./.changeset/config.json), so Changesets
never versions it, and the Release workflow leaves it out of `pnpm publish`
(`--filter='!create-uptimizr'`). There are two reasons:

- It is **unscoped** (`create-uptimizr`, not `@uptimizr/create-uptimizr`), so it falls outside the
  `@uptimizr` scope that the automated OIDC release publishes.
- npm won't let automation publish a **brand-new unscoped** package, so the name has to be claimed
  by a human first anyway.

To release it (initial publish and every subsequent change), do it manually from an account with
publish rights, bumping the version in its `package.json` yourself:

```bash
pnpm --filter create-uptimizr build
cd oss/packages/create-uptimizr
npm publish   # interactive login / 2FA; --access public is taken from publishConfig
```

Because Changesets ignores it, bumping the other `@uptimizr/*` packages never touches
`create-uptimizr`, and the automated release will simply skip it. Keep the manual step.

## License

By contributing to the `oss/` tree, you agree your contributions are licensed under
[Apache-2.0](./LICENSE).
