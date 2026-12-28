import { describe, expect, it } from "vitest";
import {
  createOwnerApiKey,
  describeCliStore,
  openCliStore,
  OWNER_KEY_CAPABILITIES,
  OWNER_KEY_LABEL,
  renderEnv,
  resolveCliStoreKind,
} from "../cliStore.js";

describe("resolveCliStoreKind", () => {
  it("defaults to duckdb when COLLECTOR_STORE is unset or blank", () => {
    expect(resolveCliStoreKind({})).toBe("duckdb");
    expect(resolveCliStoreKind({ COLLECTOR_STORE: "" })).toBe("duckdb");
    expect(resolveCliStoreKind({ COLLECTOR_STORE: "  " })).toBe("duckdb");
  });

  it("accepts every persistent store `serve` knows", () => {
    for (const store of ["duckdb", "postgres", "mssql", "clickhouse"]) {
      expect(resolveCliStoreKind({ COLLECTOR_STORE: store })).toBe(store);
    }
  });

  it("rejects the memory store with a pointer to its seed variables", () => {
    expect(() => resolveCliStoreKind({ COLLECTOR_STORE: "memory" })).toThrow(
      /COLLECTOR_MEMORY_PROJECT_ID/,
    );
  });

  it("rejects unknown stores instead of silently bootstrapping DuckDB", () => {
    expect(() => resolveCliStoreKind({ COLLECTOR_STORE: "sqlite" })).toThrow(
      /Unknown COLLECTOR_STORE "sqlite"/,
    );
  });
});

describe("describeCliStore", () => {
  it("names each store without its credentials", () => {
    const secret = { user: "admin", password: "hunter2" };
    const described = [
      describeCliStore({
        COLLECTOR_STORE: "postgres",
        POSTGRES_URL: `postgresql://${secret.user}:${secret.password}@db.local:5432/stats`,
      }),
      describeCliStore({
        COLLECTOR_STORE: "mssql",
        MSSQL_URL: `Server=sql.local,1433;Database=stats;User Id=${secret.user};Password=${secret.password}`,
      }),
      describeCliStore({
        COLLECTOR_STORE: "clickhouse",
        CLICKHOUSE_URL: `http://${secret.user}:${secret.password}@ch.local:8123`,
        CLICKHOUSE_DATABASE: "stats",
      }),
    ];
    expect(described).toEqual([
      "postgres (db.local:5432/stats, schema public)",
      "mssql (sql.local/stats)",
      "clickhouse (ch.local:8123/stats)",
    ]);
  });

  it.each(["/", "?", "#"])("prints only the kind when a password holds a raw %s", (char) => {
    const at = `u:1234${char}SECRETPW@host`;
    expect(
      describeCliStore({ COLLECTOR_STORE: "postgres", POSTGRES_URL: `postgres://${at}/db` }),
    ).toBe("postgres");
    expect(
      describeCliStore({ COLLECTOR_STORE: "clickhouse", CLICKHOUSE_URL: `http://${at}:8123` }),
    ).toBe("clickhouse");
  });

  it.each([
    "SECRETPW",
    "u:SECRETPW",
    "localhost:5432:db:u:SECRETPW",
    "postgres://u:x@host/db&password=SECRETPW",
    "postgres://u:x@host/db;password=SECRETPW",
    "//u:SECRETPW@host:5432/db",
    "postgres://127.0.0.1;user=u;password=SECRETPW",
    "postgres://u:x@host&password=SECRETPW/db",
  ])("prints only the kind for the malformed Postgres URL %s", (url) => {
    expect(describeCliStore({ COLLECTOR_STORE: "postgres", POSTGRES_URL: url })).toBe("postgres");
  });

  it.each([
    "SECRETPW",
    "Server=host;Database=stats Password=SECRETPW",
    "Server=host;Database=d,Password=SECRETPW",
    "Server=u:SECRETPW@host;Database=d",
  ])("prints only the kind for the malformed SQL Server string %s", (url) => {
    expect(describeCliStore({ COLLECTOR_STORE: "mssql", MSSQL_URL: url })).toBe("mssql");
  });

  it("prints only the kind when a schema or another setting isn't a plain name", () => {
    const described = [
      { COLLECTOR_STORE: "postgres", POSTGRES_SCHEMA: "public;password=SECRETPW" },
      { COLLECTOR_STORE: "clickhouse", CLICKHOUSE_DATABASE: "stats;password=SECRETPW" },
      { COLLECTOR_STORE: "clickhouse", CLICKHOUSE_URL: "http://host;password=SECRETPW" },
    ].map((env) => describeCliStore(env));
    expect(described).toEqual(["postgres", "clickhouse", "clickhouse"]);
  });

  it("shows an IPv6 address", () => {
    expect(
      describeCliStore({
        COLLECTOR_STORE: "postgres",
        POSTGRES_URL: "postgres://u:p@[::1]:5432/db",
      }),
    ).toBe("postgres ([::1]:5432/db, schema public)");
    expect(
      describeCliStore({ COLLECTOR_STORE: "clickhouse", CLICKHOUSE_URL: "http://[::1]:8123" }),
    ).toBe("clickhouse ([::1]:8123/uptimizr)");
  });
});

describe("openCliStore (duckdb)", () => {
  it("migrates the store and mints a project + API key", async () => {
    const store = await openCliStore({ COLLECTOR_STORE: "duckdb", DUCKDB_PATH: ":memory:" });
    try {
      const project = await store.createProject("My Game");
      expect(project.id).toMatch(/[0-9a-f-]{36}/);
      expect(project.name).toBe("My Game");
      const { key } = await store.createApiKey(project.id);
      expect(key.length).toBeGreaterThan(16);
    } finally {
      await store.close();
    }
  });

  it("still defaults a bare createApiKey to the read-only `query` capability", async () => {
    const store = await openCliStore({ COLLECTOR_STORE: "duckdb", DUCKDB_PATH: ":memory:" });
    try {
      const project = await store.createProject("Agent Key");
      const { record } = await store.createApiKey(project.id);
      expect(record.capabilities).toEqual(["query"]);
      expect(record.label).toBeNull();
    } finally {
      await store.close();
    }
  });
});

describe("list-keys / revoke-key (#329)", () => {
  it("lists what new-key minted and revokes it by id", async () => {
    const store = await openCliStore({ COLLECTOR_STORE: "duckdb", DUCKDB_PATH: ":memory:" });
    try {
      const project = await store.createProject("Agent Key");
      const { record } = await store.createApiKey(project.id, { label: "agent" });
      expect(await store.listApiKeys(project.id)).toEqual([record]);
      expect(await store.listApiKeys("nope")).toEqual([]);

      expect((await store.revokeApiKey(record.id))?.revokedAt).toBeInstanceOf(Date);
      expect((await store.listApiKeys())[0]?.revokedAt).toBeInstanceOf(Date);
      expect(await store.revokeApiKey("nope")).toBeNull();
    } finally {
      await store.close();
    }
  });
});

describe("createOwnerApiKey (what `init` / `new-project` mint)", () => {
  it("is the full owner set: query, query:raw and annotate", () => {
    // Pinned deliberately: the first key drives the dashboard, session replay,
    // live follow and scene regions, so a self-hoster never has to re-mint and
    // swap a key in after switching ENABLE_RAW_SESSION_RETENTION on.
    expect(OWNER_KEY_CAPABILITIES).toEqual(["query", "query:raw", "annotate"]);
    expect(OWNER_KEY_LABEL).toBe("owner");
  });

  it("writes that capability set and label onto the minted key", async () => {
    const store = await openCliStore({ COLLECTOR_STORE: "duckdb", DUCKDB_PATH: ":memory:" });
    try {
      const project = await store.createProject("My Game");
      const { key, record } = await createOwnerApiKey(store, project.id);
      expect(key.length).toBeGreaterThan(16);
      expect(record.projectId).toBe(project.id);
      // The store canonicalises a capability set into `API_KEY_CAPABILITIES`
      // order, so the round-tripped record reads `query, annotate, query:raw` —
      // the same three grants, deduplicated and ordered by the store.
      expect(record.capabilities).toEqual(["query", "annotate", "query:raw"]);
      expect([...record.capabilities].sort()).toEqual([...OWNER_KEY_CAPABILITIES].sort());
      expect(record.label).toBe("owner");
      // The owner key is not a rate-limit exception: it falls back to the
      // collector's COLLECTOR_RATE_LIMIT_* defaults like any other key.
      expect(record.rateLimit).toBeNull();
    } finally {
      await store.close();
    }
  });
});

describe("renderEnv", () => {
  it("writes the DuckDB defaults when nothing is configured", () => {
    const env = renderEnv("s3cret", "duckdb", {});
    expect(env).toContain("VISITOR_HASH_SECRET=s3cret");
    expect(env).toContain("COLLECTOR_STORE=duckdb");
    expect(env).toContain("DUCKDB_PATH=./data/uptimizr.duckdb");
    expect(env).toContain("COLLECTOR_PORT=4318");
  });

  it("persists the selected store and the connection variables that were set", () => {
    const env = renderEnv("s3cret", "postgres", {
      POSTGRES_URL: "postgresql://u:p@db:5432/uptimizr",
      POSTGRES_SCHEMA: "analytics",
      COLLECTOR_PORT: "5000",
      MSSQL_URL: "Server=elsewhere",
    });
    expect(env).toContain("COLLECTOR_STORE=postgres");
    expect(env).toContain("POSTGRES_URL=postgresql://u:p@db:5432/uptimizr");
    expect(env).toContain("POSTGRES_SCHEMA=analytics");
    expect(env).toContain("COLLECTOR_PORT=5000");
    expect(env).not.toContain("POSTGRES_POOL_MAX");
    expect(env).not.toContain("DUCKDB_PATH");
    expect(env).not.toContain("MSSQL_URL");
  });
});
