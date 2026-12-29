import { expect, test } from "@playwright/test";

import { DUCKDB_PATH } from "./constants.js";
import { resolveE2eStore } from "./store.js";

/**
 * The seed deletes the store that `resolveE2eStore` returns, so these cases are what
 * keeps a run from emptying a database that holds anything else. No browser needed.
 */

const POSTGRES_URL = "postgresql://me:secret@db.example.test:5432/app";
const CLICKHOUSE_URL = "http://db.example.test:8123";
const MSSQL_URL = "Server=db.example.test,1433;User Id=me;Password=secret;Database=";

test("DuckDB is the default and never uses the developer's own file", async () => {
  const expected = { kind: "duckdb", target: DUCKDB_PATH };
  expect(await resolveE2eStore({})).toMatchObject(expected);
  expect(await resolveE2eStore({ COLLECTOR_STORE: "" })).toMatchObject(expected);
  expect(
    await resolveE2eStore({ COLLECTOR_STORE: "duckdb", DUCKDB_PATH: "/data/uptimizr.duckdb" }),
  ).toEqual({ ...expected, env: { COLLECTOR_STORE: "duckdb", DUCKDB_PATH } });
});

test("each server store uses a dedicated schema or database", async () => {
  expect(await resolveE2eStore({ COLLECTOR_STORE: "postgres", POSTGRES_URL })).toEqual({
    kind: "postgres",
    target: "uptimizr_e2e",
    env: { COLLECTOR_STORE: "postgres", POSTGRES_URL, POSTGRES_SCHEMA: "uptimizr_e2e" },
  });
  expect(
    await resolveE2eStore({
      COLLECTOR_STORE: "clickhouse",
      CLICKHOUSE_URL,
      CLICKHOUSE_DATABASE: "uptimizr_e2e_mine",
    }),
  ).toEqual({
    kind: "clickhouse",
    target: "uptimizr_e2e_mine",
    env: {
      COLLECTOR_STORE: "clickhouse",
      CLICKHOUSE_URL,
      CLICKHOUSE_DATABASE: "uptimizr_e2e_mine",
    },
  });
  expect(
    await resolveE2eStore({ COLLECTOR_STORE: "mssql", MSSQL_URL: `${MSSQL_URL}uptimizr_e2e` }),
  ).toEqual({
    kind: "mssql",
    target: "uptimizr_e2e",
    env: {
      COLLECTOR_STORE: "mssql",
      MSSQL_URL: `${MSSQL_URL}uptimizr_e2e`,
      MSSQL_DATABASE: "uptimizr_e2e",
    },
  });
});

for (const [name, env, message] of [
  ["an unknown store", { COLLECTOR_STORE: "sqlite" }, /Unknown COLLECTOR_STORE "sqlite"/],
  ["the memory store", { COLLECTOR_STORE: "memory" }, /Unknown COLLECTOR_STORE "memory"/],
  ["Postgres without an address", { COLLECTOR_STORE: "postgres" }, /needs POSTGRES_URL/],
  ["ClickHouse without an address", { COLLECTOR_STORE: "clickhouse" }, /needs CLICKHOUSE_URL/],
  ["SQL Server without an address", { COLLECTOR_STORE: "mssql" }, /needs MSSQL_URL/],
  [
    "a Postgres schema that is not for tests",
    { COLLECTOR_STORE: "postgres", POSTGRES_URL, POSTGRES_SCHEMA: "public" },
    /refuses the name in POSTGRES_SCHEMA/,
  ],
  [
    "a name that only starts like the test schema",
    { COLLECTOR_STORE: "postgres", POSTGRES_URL, POSTGRES_SCHEMA: "uptimizr_e2efoo" },
    /refuses/,
  ],
  [
    "a name with SQL in it",
    { COLLECTOR_STORE: "postgres", POSTGRES_URL, POSTGRES_SCHEMA: "uptimizr_e2e_a; DROP" },
    /refuses/,
  ],
  [
    "Postgres options in the URL, which would move the schema",
    { COLLECTOR_STORE: "postgres", POSTGRES_URL: `${POSTGRES_URL}?options=-csearch_path%3Dpublic` },
    /Remove `options`/,
  ],
  [
    "a ClickHouse database that is not for tests",
    { COLLECTOR_STORE: "clickhouse", CLICKHOUSE_URL, CLICKHOUSE_DATABASE: "uptimizr" },
    /refuses the name in CLICKHOUSE_DATABASE/,
  ],
  [
    "a ClickHouse URL with a database of its own",
    { COLLECTOR_STORE: "clickhouse", CLICKHOUSE_URL: `${CLICKHOUSE_URL}/uptimizr` },
    /not in CLICKHOUSE_URL/,
  ],
  [
    "a SQL Server database that is not for tests",
    { COLLECTOR_STORE: "mssql", MSSQL_URL: `${MSSQL_URL}master` },
    /refuses the name in the Database of MSSQL_URL/,
  ],
  [
    "SQL Server with an empty database",
    { COLLECTOR_STORE: "mssql", MSSQL_URL: MSSQL_URL },
    /refuses the name in the Database of MSSQL_URL/,
  ],
  [
    "SQL Server without a database, where the collector opens its default",
    { COLLECTOR_STORE: "mssql", MSSQL_URL: "Server=db.example.test;User Id=me;Password=secret" },
    /refuses the name in the Database of MSSQL_URL/,
  ],
  [
    "SQL Server with two databases, where the last one counts",
    { COLLECTOR_STORE: "mssql", MSSQL_URL: `${MSSQL_URL}uptimizr_e2e;Initial Catalog=uptimizr` },
    /refuses the name in the Database of MSSQL_URL/,
  ],
  [
    "SQL Server with the test database only inside another setting",
    {
      COLLECTOR_STORE: "mssql",
      MSSQL_URL:
        'Server=db.example.test;Application Name="x;Database=uptimizr_e2e;y";Password=secret',
    },
    /refuses the name in the Database of MSSQL_URL/,
  ],
  [
    "SQL Server with a comma for a semicolon",
    {
      COLLECTOR_STORE: "mssql",
      MSSQL_URL: "Server=db.example.test;Database=uptimizr_e2e,Password=secret",
    },
    /refuses the name in the Database of MSSQL_URL/,
  ],
  [
    "SQL Server with a space for a semicolon",
    {
      COLLECTOR_STORE: "mssql",
      MSSQL_URL: "Server=db.example.test;Database=uptimizr_e2e Password=secret",
    },
    /refuses the name in the Database of MSSQL_URL/,
  ],
  [
    "a SQL Server address that can't be parsed",
    { COLLECTOR_STORE: "mssql", MSSQL_URL: `${MSSQL_URL}uptimizr_e2e;Password="secret` },
    /not a valid connection string/,
  ],
  [
    "a ClickHouse database with the password after it",
    { COLLECTOR_STORE: "clickhouse", CLICKHOUSE_URL, CLICKHOUSE_DATABASE: "uptimizr_e2e secret" },
    /refuses the name in CLICKHOUSE_DATABASE/,
  ],
] as const) {
  test(`refuses ${name}, without repeating the password`, async () => {
    const error: unknown = await resolveE2eStore(env).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toMatch(message);
    expect(String(error)).not.toContain("secret");
  });
}
