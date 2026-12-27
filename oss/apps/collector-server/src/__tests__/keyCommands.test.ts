import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openCliStore, type CliStore } from "../cliStore.js";

const PACKAGE_DIR = fileURLToPath(new URL("../..", import.meta.url));

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Run the real `uptimizr` CLI in its own process. */
function runCli(args: readonly string[], env: Record<string, string>): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
      cwd: PACKAGE_DIR,
      env: { ...process.env, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

/** `list-keys` and `revoke-key` through the real CLI process (#329). */
describe("uptimizr list-keys / revoke-key", { timeout: 60_000 }, () => {
  let dir: string;
  let file: string;

  const withStore = async <T>(use: (store: CliStore) => Promise<T>): Promise<T> => {
    const store = await openCliStore({ COLLECTOR_STORE: "duckdb", DUCKDB_PATH: file });
    try {
      return await use(store);
    } finally {
      await store.close();
    }
  };
  const activeKeys = () =>
    withStore(async (store) => (await store.listApiKeys()).filter((key) => !key.revokedAt).length);

  const cli = (...args: string[]) => runCli(args, { COLLECTOR_STORE: "duckdb", DUCKDB_PATH: file });

  /** Calls that are refused before the store is opened, so they can run side by side. */
  const refused = (calls: string[][]) =>
    Promise.all(calls.map(async (args) => ({ args, ...(await cli(...args)) })));

  /** Two projects: the first with two keys, the second with one. */
  const seed = () =>
    withStore(async (store) => {
      const project = await store.createProject("Demo");
      const other = await store.createProject("Other");
      return {
        project,
        other,
        agent: await store.createApiKey(project.id, { label: "agent" }),
        // A label that would redraw the line above it and add one of its own.
        forged: await store.createApiKey(project.id, { label: "ok\u001b[2K\n\u009b1A\u202Efake" }),
        elsewhere: await store.createApiKey(other.id, { label: "elsewhere" }),
      };
    });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "uptimizr-key-commands-"));
    file = join(dir, "store.duckdb");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists keys and names the store, without a key, a hash or a control character", async () => {
    const { project, agent, forged, elsewhere } = await seed();

    const all = await cli("list-keys");
    expect(all.status).toBe(0);
    expect(JSON.parse(all.stdout)).toHaveLength(3);
    expect(all.stderr).toContain(`Store: duckdb (${file})`);

    const one = await cli("list-keys", project.id);
    expect(one.status).toBe(0);
    const ids = (JSON.parse(one.stdout) as { id: string }[]).map((key) => key.id).sort();
    expect(ids).toEqual([agent.record.id, forged.record.id].sort());
    expect(one.stderr).toContain("ok\uFFFD[2K\uFFFD\uFFFD1A\uFFFDfake");
    expect(one.stdout).toContain("\\u001b[2K\\n\\u009b1A\\u202efake");

    const output = all.stdout + all.stderr + one.stdout + one.stderr;
    for (const { key } of [agent, forged, elsewhere]) expect(output).not.toContain(key);
    expect(output).not.toMatch(/hash/i);
    expect(output.replaceAll(/\r?\n/g, "")).not.toMatch(/[\p{Cc}\p{Cf}]/u);
  });

  it("revokes one key, says so when it already was, and flags a project's last one", async () => {
    const { project, agent, forged, elsewhere } = await seed();

    const first = await cli("revoke-key", agent.record.id);
    expect(first.status).toBe(0);
    expect(first.stderr).toContain(`✓ API key ${agent.record.id} (agent) is revoked`);
    expect(first.stderr).not.toContain("last active key");
    const revokedAt = (JSON.parse(first.stdout) as { revokedAt: string }).revokedAt;
    expect(Date.parse(revokedAt)).not.toBeNaN();

    const again = await cli("revoke-key", agent.record.id);
    expect(again.status).toBe(0);
    expect(again.stderr).toContain(`was already revoked at ${revokedAt}`);
    expect(again.stderr).not.toContain("✓");
    expect(JSON.parse(again.stdout)).toMatchObject({ id: agent.record.id, revokedAt });

    const last = await cli("revoke-key", forged.record.id);
    expect(last.status).toBe(0);
    expect(last.stderr).toContain(`the last active key of project ${project.id}`);

    const left = await withStore((store) => store.listApiKeys());
    expect(left.filter((key) => !key.revokedAt).map((key) => key.id)).toEqual([
      elsewhere.record.id,
    ]);
  });

  it("refuses an unknown id", async () => {
    await seed();
    for (const args of [
      ["revoke-key", "nope"],
      ["list-keys", "nope"],
    ]) {
      const { status, stdout, stderr } = await cli(...args);
      expect(status).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toMatch(/No (API key|project) with that id in this store/);
    }
    expect(await activeKeys()).toBe(3);
  });

  it("refuses extra arguments and options instead of ignoring them", async () => {
    const { project, other, agent, forged } = await seed();
    const results = await refused([
      ["revoke-key"],
      ["revoke-key", ""],
      ["revoke-key", agent.record.id, forged.record.id],
      ["revoke-key", agent.record.id, "--project", other.id],
      ["revoke-key", "--yes", agent.record.id],
      ["list-keys", "--project", project.id],
      ["list-keys", `--project=${project.id}`],
      ["list-keys", project.id, other.id],
    ]);
    for (const { args, status, stdout, stderr } of results) {
      expect(status, args.join(" ")).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toContain(`Usage: uptimizr ${args[0]}`);
    }
    expect(await activeKeys()).toBe(3);
  });

  it("never repeats a pasted key", async () => {
    const { agent } = await seed();
    const results = await refused([
      ["revoke-key", agent.key],
      ["revoke-key", ` ${agent.key}`],
      ["revoke-key", `x-api-key:${agent.key}`],
      ["revoke-key", "some-id", agent.key],
      ["list-keys", agent.key],
      ["list-keys", `--key=${agent.key}`],
      // Without a command, the key stands where the command belongs.
      [agent.key],
      [` ${agent.key}`],
    ]);
    const others = await refused([
      ["new-key", agent.key],
      ["new-project", agent.key],
      ["regions", agent.key],
      ["regions", "get", "lobby", "--project", agent.key],
      ["agent", agent.key],
      ["subscriptions", "list", `--project=${agent.key}`],
    ]);
    results.push(...others);
    for (const { status, stdout, stderr } of results) {
      expect(status).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toContain("That looks like an API key");
      expect(stderr).not.toContain(agent.key);
      expect(stderr).not.toContain(agent.key.slice(4));
    }
    expect(await activeKeys()).toBe(3);
  });

  it("names an unknown command only if it is too short to be a key", async () => {
    const pasted = "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4";
    const [typo, long] = await refused([["revoke-keys"], [pasted]]);
    expect(typo!.status).toBe(1);
    expect(typo!.stderr).toContain("Unknown command: revoke-keys");
    expect(long!.status).toBe(1);
    expect(long!.stderr).toContain("Unknown command.");
    expect(long!.stderr).not.toContain(pasted);
  });

  it("says to stop the collector when the DuckDB file is in use", async () => {
    const { agent } = await seed();
    const { status, stdout, stderr } = await withStore(async () =>
      cli("revoke-key", agent.record.id),
    );
    expect(status).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("Stop the collector");
    expect(await activeKeys()).toBe(3);
  });
});

const clickhouse = (url: string) => ({ COLLECTOR_STORE: "clickhouse", CLICKHOUSE_URL: url });
const postgres = (url: string) => ({ COLLECTOR_STORE: "postgres", POSTGRES_URL: url });
const mssql = (url: string) => ({ COLLECTOR_STORE: "mssql", MSSQL_URL: url });

/** Everything the CLI prints for a setting that holds a password in the wrong place. */
describe("a malformed store setting", { timeout: 60_000 }, () => {
  it.each([
    [
      "the ClickHouse URL",
      "The ClickHouse settings are not valid",
      [
        ["list-keys", clickhouse("http://u:SECRETPW/x@127.0.0.1:1")],
        ["list-keys", clickhouse("http://u:SECRETPW?x@127.0.0.1:1")],
        ["list-keys", clickhouse("http://u:SECRETPW#x@127.0.0.1:1")],
        ["list-keys", clickhouse("http://u:SECRETPW\\x@127.0.0.1:1")],
        ["list-keys", clickhouse("http://u:1234?SECRETPW@127.0.0.1")],
        ["serve", clickhouse("http://u:SECRETPW/x@127.0.0.1:1")],
        ["new-project", clickhouse("http://u:SECRETPW/x@127.0.0.1:1")],
        ["migrate", clickhouse("http://u:SECRETPW/x@127.0.0.1:1")],
      ],
    ],
    [
      "the SQL Server connection string",
      "Invalid SQL Server",
      [
        ["list-keys", mssql("Server=127.0.0.1,1;Database=stats Password=SECRETPW")],
        ["list-keys", mssql("Server=127.0.0.1,1;Database=d,Password=SECRETPW")],
        ["list-keys", mssql("Server=u:SECRETPW@127.0.0.1;Database=d")],
        ["list-keys", mssql("Server=127.0.0.1 Password=SECRETPW;Database=d")],
        ["list-keys", mssql("Server=127.0.0.1,1;Database=d;User Id=sa,Password=SECRETPW")],
        ["serve", mssql("Server=127.0.0.1,1;Database=d,Password=SECRETPW")],
      ],
    ],
    [
      "the Postgres address",
      "Invalid Postgres address",
      [
        ["list-keys", postgres("//u:SECRETPW@127.0.0.1:1/db")],
        ["list-keys", postgres("postgres://127.0.0.1;user=u;password=SECRETPW")],
        ["serve", postgres("//u:SECRETPW@127.0.0.1:1/db")],
      ],
    ],
  ] as const)("never prints the password in %s", async (_setting, message, calls) => {
    const results = await Promise.all(
      calls.map(([command, env]) =>
        runCli([command], { VISITOR_HASH_SECRET: "test-secret", ...env }),
      ),
    );
    for (const [i, { status, stdout, stderr }] of results.entries()) {
      expect(status, calls[i]!.join(" ")).toBe(1);
      expect(stderr).toContain(message);
      expect(stdout + stderr).not.toContain("SECRETPW");
    }
  });
});
