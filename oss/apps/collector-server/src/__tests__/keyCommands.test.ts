import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openCliStore, type CliStore } from "../cliStore.js";

const PACKAGE_DIR = fileURLToPath(new URL("../..", import.meta.url));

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

  const cli = (...args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
        cwd: PACKAGE_DIR,
        env: { ...process.env, COLLECTOR_STORE: "duckdb", DUCKDB_PATH: file },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });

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
    for (const { status, stdout, stderr } of results) {
      expect(status).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toContain("That looks like an API key");
      expect(stderr).not.toContain(agent.key);
      expect(stderr).not.toContain(agent.key.slice(4));
    }
    expect(await activeKeys()).toBe(3);
  });

  it("still names an unknown command", async () => {
    const { status, stderr } = await cli("revoke-keys");
    expect(status).toBe(1);
    expect(stderr).toContain("Unknown command: revoke-keys");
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
