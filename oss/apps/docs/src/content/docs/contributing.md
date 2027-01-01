---
title: Contributing
description: Work on Uptimizr itself — clone the monorepo, run it from source, and follow the project conventions.
lastUpdated: 2027-01-01
---

These docs are for **using** Uptimizr — you install a connector from npm and self-host the collector
([Run the collector](/docs/deploy/collector/)). This page is the short version for the other
audience: people who want to **help build the open-source project**.

Uptimizr is developed as a single pnpm + Turborepo monorepo on GitHub. You only need the repo if you
are changing Uptimizr's own code — not to run it.

## Quick start (from source)

```bash
git clone https://github.com/RaananW/Uptimizr.git
cd Uptimizr
pnpm install
cp .env.example .env

pnpm build       # build all packages
pnpm lint
pnpm typecheck
pnpm test
```

Run the collector + dashboard from source while you work:

```bash
pnpm db:setup        # create the DuckDB file + seed a project & API key
pnpm dev:collector   # Fastify ingestion + query API (COLLECTOR_STORE=duckdb)
pnpm dev:dashboard   # optional: the analytics dashboard
```

To work on the **ClickHouse scale store** (`COLLECTOR_STORE=clickhouse`), start a local ClickHouse
and point the collector at it:

```bash
pnpm stack:up        # ClickHouse on :8123 (infra/docker, containers uptimizr-oss-*)
COLLECTOR_STORE=clickhouse pnpm dev:collector
pnpm test:parity:clickhouse
```

The store creates its database and tables on first boot. A live ClickHouse also unlocks the
cross-engine parity and store tests in `@uptimizr/db-clickhouse` (they skip gracefully when it is unreachable,
so the default `pnpm test` stays Docker-free). In CI the opt-in **Store parity (ClickHouse)** job
runs them against a ClickHouse 24.8 service container with `CLICKHOUSE_PARITY_REQUIRED=1`, so an
unreachable server fails instead of skipping. The nightly workflow runs them against the newest ClickHouse
release too, because self-hosters bring their own server.

The same applies to the **Postgres store** (`COLLECTOR_STORE=postgres`): `pnpm stack:up` also
starts a `postgres:16` service, and the parity + store suites in `@uptimizr/db-postgres` run
against it whenever `POSTGRES_URL` (or `DATABASE_URL`) is reachable — they assert every
aggregation against both the golden output and DuckDB directly, and skip otherwise:

```bash
pnpm stack:up
COLLECTOR_STORE=postgres pnpm dev:collector
pnpm test:parity:postgres
```

In CI the opt-in **Store parity (Postgres)** job runs the same suite against a service container.

Likewise for the **SQL Server store** (`COLLECTOR_STORE=mssql`): `pnpm stack:up` starts a
`mcr.microsoft.com/mssql/server:2022-latest` service, and the parity + store suites in
`@uptimizr/db-mssql` run against it whenever the server behind `MSSQL_URL` (or the discrete
`MSSQL_*` variables) is reachable:

```bash
pnpm stack:up
pnpm test:parity:mssql
```

The stack's host ports are defaults (`8123`, `9000`, `5432`, `1433`, Adminer `8080`). If one is
taken, override it in your `.env` with `CLICKHOUSE_HTTP_HOST_PORT`, `CLICKHOUSE_NATIVE_HOST_PORT`,
`POSTGRES_HOST_PORT`, `MSSQL_HOST_PORT` or `ADMINER_HOST_PORT`. The connection URLs in `.env`
reference those variables, so the `dev:*` and `test:parity:*` scripts follow them. The
Compose project is pinned to `uptimizr-oss` (containers `uptimizr-oss-*`, volumes `uptimizr-oss_*`),
so it cannot collide with another repository's `infra/docker` stack, which Compose would otherwise
also name `docker`.

In CI the opt-in **Store parity (MSSQL)** job runs it against a SQL Server 2022 service container
with `MSSQL_PARITY_REQUIRED=1`, so an unreachable server fails instead of skipping.

Every run of these suites works in databases (Postgres: schemas) with a name of its own, and drops
them at the end, so several runs can share one server. To choose the start of the names yourself, set
`POSTGRES_TEST_SCHEMA`, `MSSQL_TEST_DATABASE` or `CLICKHOUSE_TEST_DATABASE`: `agent_a` gives
`agent_a_store_test`, `agent_a_parity_test` and so on. A run first drops whatever already has these
names, so never use the same value for two runs at once.

### Leftover test databases

A run that is killed can't drop its databases. Their names say when it started, in UTC, and in which
process: `uptimizr_run_<yyyymmddhhmm>_<pid>_<random>_<suite>_test`. Nothing removes them on its own.
These commands drop the ones that are more than a day old, so they don't touch a run that is still
going. They are for a Bash shell and the containers of `pnpm stack:up`:

```bash
# Postgres
docker exec -i uptimizr-oss-postgres psql -U uptimizr <<'SQL'
SELECT format('DROP SCHEMA %I CASCADE', nspname) FROM pg_namespace
WHERE nspname ~ '^uptimizr_run_[0-9]{12}_.*_test$'
  AND substr(nspname, 14, 12) < to_char(now() AT TIME ZONE 'UTC' - interval '1 day', 'YYYYMMDDHH24MI')
\gexec
SQL

# SQL Server
docker exec -i uptimizr-oss-mssql bash -c \
  'exec /opt/mssql-tools18/bin/sqlcmd -C -S localhost -U sa -P "$MSSQL_SA_PASSWORD"' <<'SQL'
DECLARE @sql nvarchar(max) = N'';
SELECT @sql += N'DROP DATABASE ' + QUOTENAME(name) + N';' FROM sys.databases
WHERE name LIKE 'uptimizr[_]run[_]' + REPLICATE('[0-9]', 12) + '[_]%[_]test'
  AND SUBSTRING(name, 14, 12) < FORMAT(DATEADD(day, -1, SYSUTCDATETIME()), 'yyyyMMddHHmm');
EXEC (@sql);
GO
SQL

# ClickHouse
docker exec -i uptimizr-oss-clickhouse sh -c 'clickhouse-client -q "$(cat)" | clickhouse-client -n' <<'SQL'
SELECT 'DROP DATABASE ' || name || ';' FROM system.databases
WHERE match(name, '^uptimizr_run_[0-9]{12}_.*_test$')
  AND substring(name, 14, 12) < formatDateTime(now('UTC') - INTERVAL 1 DAY, '%Y%m%d%H%i')
SQL
```

For the full end-to-end loop (collector, dashboard, a playground scene, replay), see the repo's
manual testing guide and the `run-local-stack` workflow.

## House rules

- **Self-contained OSS.** `oss/` is Apache-2.0 and self-contained; keep storage details behind the
  `@uptimizr/db` contracts so the store stays swappable.
- **Events live once.** Every event shape is a Zod schema in `@uptimizr/schema`; import event types,
  never redefine them. Keep events replay-complete (ordered, timestamped, `sessionId`-keyed).
- **Privacy first.** No client-side persistent IDs and no PII by default.
- **TypeScript strict**, ESM, validate external input with Zod at the boundary.
- **Conventional Commits**, and add an ADR for significant decisions.

The authoritative, always-current version of these rules lives in
[`CONTRIBUTING.md`](https://github.com/RaananW/Uptimizr/blob/main/CONTRIBUTING.md) and
[`AGENTS.md`](https://github.com/RaananW/Uptimizr/blob/main/AGENTS.md) in the repo. Start there, then
open an issue or PR.
