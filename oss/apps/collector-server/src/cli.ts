#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseCapabilityList, type ApiKeyRecord } from "@uptimizr/db";
import { sceneIdSchema, sceneRegionsSchema, type SceneRegion } from "@uptimizr/schema";
import {
  createOwnerApiKey,
  openCliStore,
  renderEnv,
  resolveCliStoreKind,
  type CliStoreKind,
} from "./cliStore.js";

/**
 * Unified `uptimizr` CLI (ADR 0029) — collapses the multi-step npm self-host
 * (`export VISITOR_HASH_SECRET` → `uptimizr-db-new-project` → `uptimizr-collector`)
 * into `uptimizr init && uptimizr serve`.
 *
 * Subcommands:
 * - `init`               — generate a visitor-hash secret, create + migrate the
 *                          store, mint a first project + owner API key, and
 *                          write `.env`.
 * - `serve` (default)    — run the ingestion + query API (see {@link serve}).
 * - `new-project <name>` — mint an additional project + owner API key.
 * - `new-key <id>`       — mint an additional API key on an existing project,
 *                          with an explicit capability set, label and per-key
 *                          rate limit (#309, ADR 0051 §7).
 * - `list-keys [id]`     — list API keys, for one project or all (#329).
 * - `revoke-key <id>`    — revoke an API key by its id (#329).
 * - `migrate`            — apply store migrations.
 * - `regions set|get`    — declare / read a scene's named regions (ADR 0051 §2).
 * - `agent report`       — run a read-only analytics agent once and write a
 *                          Markdown report (#312, ADR 0051 §6). Implemented in
 *                          `agentReport.ts` and imported lazily, so the agent
 *                          stack is never loaded by `serve`.
 * - `subscriptions …`    — list / add / remove / dry-run the project's
 *                          conditional subscriptions (#311, ADR 0051 §6).
 *
 * Every command targets the store selected by `COLLECTOR_STORE` — the OSS
 * DuckDB default (no Docker, no external database; ADR 0020), or the optional
 * `postgres` / `mssql` / `clickhouse` stores — read through the same connection
 * variables `serve` uses, so the project minted by `init` is the one the running
 * collector resolves.
 */

const ENV_FILE = resolve(process.cwd(), ".env");

/**
 * Printed next to every owner key so the narrower key an agent should get is one
 * copy-paste away, rather than the operator's own key being pasted into an MCP
 * client (ADR 0051 §7).
 */
const AGENT_KEY_HINT =
  "Give agents/MCP clients a narrower key: uptimizr new-key <projectId> --capabilities query";

/** Load a local `.env` (Node 22 built-in) so `serve`/`migrate` see config without a wrapper. */
function loadLocalEnv(): void {
  if (existsSync(ENV_FILE)) {
    process.loadEnvFile(ENV_FILE);
  }
}

/** Join positional args into a project name, dropping a stray `--` separator. */
function nameArg(args: string[]): string {
  return args
    .filter((a) => a !== "--")
    .join(" ")
    .trim();
}

/**
 * Split `--flag value` / `--flag=value` pairs out of an argument list, returning
 * the flags plus whatever positional arguments remain. Deliberately tiny: the
 * CLI has no dependency on an argument parser.
 */
function parseFlags(args: string[]): { flags: Record<string, string>; rest: string[] } {
  const flags: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!arg.startsWith("--") || arg === "--") {
      if (arg !== "--") rest.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    if (eq > 2) {
      flags[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else {
      const next = args[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new Error(`Missing value for ${arg}`);
      }
      flags[arg.slice(2)] = next;
      i += 1;
    }
  }
  return { flags, rest };
}

/** Parse a positive-integer flag, or throw with an actionable message. */
function intFlag(flags: Record<string, string>, name: string): number | undefined {
  const raw = flags[name];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`--${name} must be a positive integer (got "${raw}")`);
  }
  return value;
}

/** Persist a generated secret so `serve` works on the next run. */
function ensureSecretPersisted(secret: string, generated: boolean, store: CliStoreKind): void {
  try {
    // `wx` creates the file only when it does not exist yet, so there is no
    // exists-then-write window in which another process could create it.
    writeFileSync(ENV_FILE, renderEnv(secret, store), { flag: "wx" });
    console.error(`✓ wrote ${ENV_FILE}`);
    return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  if (!generated) return;
  const content = readFileSync(ENV_FILE, "utf8");
  if (/^VISITOR_HASH_SECRET=/m.test(content)) return;
  const sep = content.length === 0 || content.endsWith("\n") ? "" : "\n";
  appendFileSync(ENV_FILE, `${sep}VISITOR_HASH_SECRET=${secret}\n`);
  console.error(`✓ added VISITOR_HASH_SECRET to ${ENV_FILE}`);
}

async function cmdInit(name: string): Promise<void> {
  loadLocalEnv();

  let secret = process.env.VISITOR_HASH_SECRET;
  const generated = !secret;
  if (!secret) {
    secret = randomBytes(32).toString("hex");
    process.env.VISITOR_HASH_SECRET = secret;
  }

  const store = resolveCliStoreKind();
  const db = await openCliStore();
  const project = await db.createProject(name);
  const { key, record } = await createOwnerApiKey(db, project.id);
  await db.close();

  ensureSecretPersisted(secret, generated, store);

  const port = Number(process.env.COLLECTOR_PORT ?? 4318);
  console.error("\n✓ Uptimizr is ready.");
  console.error(`  Store:    ${store}`);
  console.error(`  Project:  ${project.id} (${project.name})`);
  console.error(`  API key:  ${key}  (shown once — put it in your app config)`);
  console.error(`  Grants:   ${record.capabilities.join(", ")}  (label: ${record.label})`);
  console.error(`  Endpoint: http://localhost:${port}/api/v1`);
  console.error(`\n${AGENT_KEY_HINT}`);
  console.error("\nNext: uptimizr serve");
}

async function cmdNewProject(name: string): Promise<void> {
  loadLocalEnv();
  const db = await openCliStore();
  const project = await db.createProject(name);
  const { key, record } = await createOwnerApiKey(db, project.id);
  await db.close();

  console.error(`✓ project created: ${project.id} (${project.name})`);
  console.error(`  API key (shown once): ${key}`);
  console.error(`  Grants: ${record.capabilities.join(", ")} (label: ${record.label})`);
  console.error(AGENT_KEY_HINT);
  process.stdout.write(
    `${JSON.stringify({
      projectId: project.id,
      name: project.name,
      apiKey: key,
      capabilities: record.capabilities,
      label: record.label,
    })}\n`,
  );
}

/**
 * Mint an additional API key on an existing project with an explicit capability
 * set, label and optional per-key rate limit (#309, ADR 0051 §7):
 *
 * ```
 * uptimizr new-key <projectId> --capabilities query,annotate --label "weekly-report-agent"
 * ```
 *
 * Capabilities default to `query` (read-only) — the narrow key an agent or MCP
 * client should hold, and deliberately narrower than the owner key `init` /
 * `new-project` mint. `query:raw` additionally needs
 * `ENABLE_RAW_SESSION_RETENTION` on the collector before it grants anything
 * (ADR 0003).
 */
async function cmdNewKey(args: string[]): Promise<void> {
  loadLocalEnv();
  const { flags, rest } = parseFlags(args);
  const projectId = rest[0];
  if (!projectId) {
    throw new Error(
      "Usage: uptimizr new-key <projectId> [--capabilities query,annotate] [--label NAME] " +
        "[--rate-limit-max N --rate-limit-window-ms M]",
    );
  }
  const capabilities = parseCapabilityList(flags.capabilities ?? "query");
  const rateLimitMax = intFlag(flags, "rate-limit-max");
  const rateLimitWindowMs = intFlag(flags, "rate-limit-window-ms");
  if ((rateLimitMax == null) !== (rateLimitWindowMs == null)) {
    throw new Error("--rate-limit-max and --rate-limit-window-ms must be given together");
  }

  const db = await openCliStore();
  try {
    const { key, record } = await db.createApiKey(projectId, {
      capabilities,
      label: flags.label ?? null,
      rateLimit:
        rateLimitMax != null && rateLimitWindowMs != null
          ? { max: rateLimitMax, windowMs: rateLimitWindowMs }
          : null,
    });
    console.error(`✓ API key created for project ${projectId}`);
    console.error(`  Capabilities: ${record.capabilities.join(", ")}`);
    if (record.label) console.error(`  Label:        ${record.label}`);
    if (record.rateLimit) {
      console.error(
        `  Rate limit:   ${record.rateLimit.max} requests / ${record.rateLimit.windowMs} ms`,
      );
    }
    console.error(`  API key (shown once): ${key}`);
    process.stdout.write(
      `${JSON.stringify({
        projectId,
        keyId: record.id,
        capabilities: record.capabilities,
        label: record.label,
        rateLimit: record.rateLimit,
        apiKey: key,
      })}\n`,
    );
  } finally {
    await db.close();
  }
}

/** One line per key, for `list-keys`' stderr summary. */
function summarizeKey(key: ApiKeyRecord): string {
  const limit = key.rateLimit
    ? `${key.rateLimit.max} requests / ${key.rateLimit.windowMs} ms`
    : "collector default";
  return (
    `${key.id}  ${key.keyPrefix}…  ${key.label ?? "(no label)"}  [${key.capabilities.join(", ")}]\n` +
    `    project ${key.projectId} · rate limit: ${limit} · created ${key.createdAt.toISOString()}` +
    (key.revokedAt ? ` · REVOKED ${key.revokedAt.toISOString()}` : "")
  );
}

/**
 * `uptimizr list-keys [projectId]` — every API key in the store, or one project's.
 * An operator command like `new-key`: it opens the store directly and needs no key.
 * It can only show the stored prefix; the key itself was never stored.
 */
async function cmdListKeys(args: string[]): Promise<void> {
  loadLocalEnv();
  const projectId = parseFlags(args).rest[0];
  const db = await openCliStore();
  try {
    if (projectId != null && !(await db.getProject(projectId))) {
      throw new Error(`No project ${JSON.stringify(projectId)} in this store.`);
    }
    const keys = await db.listApiKeys(projectId);
    for (const key of keys) console.error(summarizeKey(key));
    if (keys.length === 0) console.error("No API keys.");
    process.stdout.write(`${JSON.stringify(keys, null, 2)}\n`);
  } finally {
    await db.close();
  }
}

/** `uptimizr revoke-key <keyId>` — revoke a key by its id. Safe to repeat. */
async function cmdRevokeKey(args: string[]): Promise<void> {
  loadLocalEnv();
  const id = parseFlags(args).rest[0];
  if (!id) throw new Error("Usage: uptimizr revoke-key <keyId> (see: uptimizr list-keys)");
  // Never echo a pasted key back into a terminal or a CI log.
  if (id.startsWith("utk_")) {
    throw new Error("That is an API key. Pass its id instead: `uptimizr list-keys` prints it.");
  }
  const db = await openCliStore();
  try {
    const key = await db.revokeApiKey(id);
    if (!key) throw new Error(`No API key with id ${JSON.stringify(id)} in this store.`);
    console.error(`✓ API key ${key.id} (${key.label ?? key.keyPrefix + "…"}) is revoked`);
    process.stdout.write(`${JSON.stringify(key)}\n`);
  } finally {
    await db.close();
  }
}

async function cmdMigrate(): Promise<void> {
  loadLocalEnv();
  // Opening the store applies its migrations, exactly as `serve` does on boot.
  const db = await openCliStore();
  await db.close();
  console.error(`✓ migrations applied (${resolveCliStoreKind()})`);
}

/** Read `--<name> <value>` (or `--<name>=<value>`) out of a command's argv tail. */
function flagArg(args: string[], name: string): string | undefined {
  const prefix = `--${name}`;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === prefix) return args[i + 1];
    if (arg.startsWith(`${prefix}=`)) return arg.slice(prefix.length + 1);
  }
  return undefined;
}

/** Positional arguments of a command: everything that is not a flag or its value. */
function positionalArgs(args: string[], flags: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") continue;
    const matched = flags.find((f) => arg === `--${f}`);
    if (matched) {
      i++; // skip the flag's value
      continue;
    }
    if (flags.some((f) => arg.startsWith(`--${f}=`))) continue;
    out.push(arg);
  }
  return out;
}

/**
 * Resolve the project a `regions` command targets: `--project <id>`, else
 * `UPTIMIZR_PROJECT_ID`. There is no "current project" concept in the OSS
 * collector (a store can hold several), so the id is explicit rather than
 * guessed — writing a scene's regions under the wrong project would silently
 * produce an empty-looking registry.
 */
function resolveProjectId(args: string[]): string {
  const projectId = flagArg(args, "project") ?? process.env.UPTIMIZR_PROJECT_ID;
  if (!projectId) {
    throw new Error(
      "No project selected. Pass --project <projectId> (or set UPTIMIZR_PROJECT_ID). " +
        "`uptimizr init` prints the id it minted.",
    );
  }
  return projectId;
}

/**
 * Parse a regions file: either a bare array of regions or the
 * `{ "regions": [...] }` envelope the HTTP endpoint takes, so the same file
 * works with `curl -d @regions.json` and with this command. Validated against
 * `sceneRegionsSchema`, so a bad box or a duplicate id fails here with a precise
 * message instead of half-writing the set.
 */
function readRegionsFile(path: string): SceneRegion[] {
  const absolute = resolve(process.cwd(), path);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(absolute, "utf8"));
  } catch (err) {
    throw new Error(`Could not read regions from ${absolute}: ${(err as Error).message}`, {
      cause: err,
    });
  }
  const candidate =
    Array.isArray(parsed) || parsed == null
      ? parsed
      : ((parsed as { regions?: unknown }).regions ?? parsed);
  const result = sceneRegionsSchema.safeParse(candidate);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid regions in ${absolute}:\n${issues}`);
  }
  return result.data;
}

/** Validate a scene id the same way the collector's route params do. */
function parseSceneId(value: string | undefined): string {
  const result = sceneIdSchema.safeParse(value);
  if (!result.success) {
    throw new Error(
      `Invalid scene id ${JSON.stringify(value ?? "")}: expected 1-64 chars of [A-Za-z0-9._:-].`,
    );
  }
  return result.data;
}

/**
 * `uptimizr regions set <sceneId> --file regions.json` — replace a scene's
 * region set in the store the collector serves (ADR 0051 §2). Replace-the-set:
 * a region left out of the file is removed, and an empty array clears the scene.
 *
 * The offline sibling of `PUT /api/v1/scenes/:sceneId/regions`, which requires
 * an `annotate`-capable key. This command takes no key at all: like
 * `new-project` and `new-key` it is an **operator** command that opens the store
 * directly, and store access is already strictly more than any capability grants.
 */
async function cmdRegionsSet(args: string[]): Promise<void> {
  loadLocalEnv();
  const positional = positionalArgs(args, ["file", "project"]);
  const sceneId = parseSceneId(positional[0]);
  const file = flagArg(args, "file");
  if (!file) throw new Error("`uptimizr regions set` needs --file <regions.json>.");
  const regions = readRegionsFile(file);
  const projectId = resolveProjectId(args);

  const db = await openCliStore();
  try {
    if (!(await db.getProject(projectId))) {
      throw new Error(`No project ${JSON.stringify(projectId)} in this store.`);
    }
    const stored = await db.putSceneRegions(projectId, sceneId, regions);
    console.error(`✓ ${stored.length} region(s) set on scene "${sceneId}" (project ${projectId})`);
    process.stdout.write(`${JSON.stringify(stored, null, 2)}\n`);
  } finally {
    await db.close();
  }
}

/** `uptimizr regions get <sceneId>` — print a scene's stored regions as JSON. */
async function cmdRegionsGet(args: string[]): Promise<void> {
  loadLocalEnv();
  const positional = positionalArgs(args, ["project"]);
  const sceneId = parseSceneId(positional[0]);
  const projectId = resolveProjectId(args);

  const db = await openCliStore();
  try {
    // Check the project first: an unknown id would otherwise read as "this scene
    // has no regions" rather than "you named the wrong project".
    if (!(await db.getProject(projectId))) {
      throw new Error(`No project ${JSON.stringify(projectId)} in this store.`);
    }
    const regions = await db.getSceneRegions(projectId, sceneId);
    console.error(`${regions.length} region(s) on scene "${sceneId}" (project ${projectId})`);
    process.stdout.write(`${JSON.stringify(regions, null, 2)}\n`);
  } finally {
    await db.close();
  }
}

/**
 * Dispatch the `agent` sub-namespace. Today it has one command, `report`; the
 * namespace exists so later agent-side commands land beside it rather than at
 * the top level.
 *
 * The implementation lives in `agentReport.ts` and is imported **lazily**: it
 * pulls in `@uptimizr/agent-core` (the tool catalog and the provider adapters),
 * which `serve`, `init` and the store commands have no business loading.
 */
async function cmdAgent(args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (sub !== "report") {
    console.error(
      `Unknown agent command ${JSON.stringify(sub ?? "")}. ` +
        "Expected: uptimizr agent report --skill <name> (see --list-skills).",
    );
    return 1;
  }
  loadLocalEnv();
  const { runAgentReport } = await import("./agentReport.js");
  return runAgentReport(rest);
}

/** Dispatch the `regions` sub-namespace (`set` / `get`). */
async function cmdRegions(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  switch (sub) {
    case "set":
      await cmdRegionsSet(rest);
      return;
    case "get":
      await cmdRegionsGet(rest);
      return;
    default:
      throw new Error(
        `Unknown regions command ${JSON.stringify(sub ?? "")}. ` +
          "Expected: uptimizr regions set <sceneId> --file <regions.json> | " +
          "uptimizr regions get <sceneId>",
      );
  }
}

/**
 * Dispatch the `subscriptions` sub-namespace (#311, ADR 0051 §6).
 *
 * Thin by design: every implementation lives in `subscriptions/cli.ts`, which is
 * where the store is opened and the evaluator is called, so this file stays a
 * parser and a switch. Loaded lazily — the subscriptions module pulls in the
 * evaluator and the whole store factory, which `uptimizr init` has no use for.
 */
async function cmdSubscriptions(args: string[]): Promise<void> {
  loadLocalEnv();
  const [sub, ...rest] = args;
  const projectId = resolveProjectId(rest);
  const positional = positionalArgs(rest, ["file", "project"]);
  const cli = await import("./subscriptions/cli.js");

  switch (sub) {
    case "list":
      await cli.cmdSubscriptionsList(projectId);
      return;
    case "add": {
      const file = flagArg(rest, "file");
      if (!file) throw new Error("`uptimizr subscriptions add` needs --file <sub.json>.");
      await cli.cmdSubscriptionsAdd(projectId, file);
      return;
    }
    case "remove": {
      const id = positional[0];
      if (!id) throw new Error("`uptimizr subscriptions remove` needs a subscription id.");
      await cli.cmdSubscriptionsRemove(projectId, id);
      return;
    }
    case "test": {
      const id = positional[0];
      if (!id) throw new Error("`uptimizr subscriptions test` needs a subscription id.");
      await cli.cmdSubscriptionsTest(projectId, id);
      return;
    }
    default:
      throw new Error(
        `Unknown subscriptions command ${JSON.stringify(sub ?? "")}. ` +
          "Expected: uptimizr subscriptions list | add --file <sub.json> | " +
          "remove <id> | test <id>",
      );
  }
}

function printUsage(): void {
  console.error(
    [
      "uptimizr — self-host the OSS 3D-analytics collector (DuckDB by default, no Docker).",
      "",
      "Usage:",
      "  uptimizr init [name]          generate a secret, create the store, mint a project + owner key, write .env",
      "  uptimizr serve                run the ingestion + query API (default)",
      "  uptimizr new-project <name>   mint an additional project + owner API key",
      "  uptimizr new-key <projectId>  mint an additional API key on an existing project",
      "  uptimizr list-keys [projectId]",
      "                                list API keys with their ids, never the keys themselves",
      "  uptimizr revoke-key <keyId>   revoke an API key; this can't be undone",
      "  uptimizr migrate              apply store migrations",
      "  uptimizr regions set <sceneId> --file <regions.json>",
      "                                declare a scene's named regions (replaces the set)",
      "  uptimizr regions get <sceneId>",
      "                                print a scene's named regions as JSON",
      "  uptimizr agent report --skill <name>",
      "                                run a read-only analytics agent once and write a",
      "                                Markdown report (see: uptimizr agent report --help)",
      "  uptimizr subscriptions list   list this project's conditional subscriptions",
      "  uptimizr subscriptions add --file <sub.json>",
      "                                store a conditional subscription (ADR 0051 §6)",
      "  uptimizr subscriptions remove <id>",
      "                                delete a subscription and its firing log",
      "  uptimizr subscriptions test <id>",
      "                                evaluate one now and print why it would (not) fire;",
      "                                never delivers — use POST /api/v1/subscriptions/:id/test",
      "                                ?deliver=true to exercise a webhook receiver",
      "  uptimizr help                 show this help",
      "",
      "`init` / `new-project` mint the operator's own key with query, query:raw and annotate —",
      "the dashboard, session replay, live follow and scene regions. Agents and MCP clients get a",
      "narrower key of their own from `new-key` (default: query).",
      "",
      "new-key options:",
      "  --capabilities <list>         comma-separated: ingest, query, annotate, query:raw",
      "                                (default: query). `query:raw` is only honoured when the",
      "                                collector runs with ENABLE_RAW_SESSION_RETENTION.",
      '  --label <name>                operator-supplied name, e.g. "weekly-report-agent"',
      "  --rate-limit-max <n>          per-key request budget (needs --rate-limit-window-ms)",
      "  --rate-limit-window-ms <ms>   per-key rate-limit window (needs --rate-limit-max)",
      "",
      "The regions and subscriptions commands target a project: pass --project <projectId> or",
      "set UPTIMIZR_PROJECT_ID. The file is either a bare array of",
      "{ id, label, bounds: [minX,minY,minZ,maxX,maxY,maxZ], description? } or a",
      '{ "regions": [...] } envelope.',
      "",
      "Every command targets the store selected by COLLECTOR_STORE (duckdb | postgres | mssql |",
      "clickhouse), using the same connection variables as `serve` (DUCKDB_PATH, POSTGRES_URL,",
      "MSSQL_URL, CLICKHOUSE_*). Unset = duckdb.",
      "",
      "`agent report` runs the headless agent loop in THIS process against the collector's",
      "query API, with the provider you configure in the environment (never persisted).",
      "Scheduling is yours — cron, a systemd timer or a GitHub Action. See",
      "`uptimizr agent report --help` for the flags, the environment and the exit codes.",
      "",
      "Quick start:  uptimizr init  &&  uptimizr serve",
    ].join("\n"),
  );
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case undefined:
    case "serve": {
      loadLocalEnv();
      const { serve } = await import("./serve.js");
      await serve();
      return;
    }
    case "init":
      await cmdInit(nameArg(rest) || "Default Project");
      return;
    case "new-project":
      await cmdNewProject(nameArg(rest) || "Project");
      return;
    case "new-key":
      await cmdNewKey(rest);
      return;
    case "list-keys":
      await cmdListKeys(rest);
      return;
    case "revoke-key":
      await cmdRevokeKey(rest);
      return;
    case "migrate":
      await cmdMigrate();
      return;
    case "regions":
      await cmdRegions(rest);
      return;
    case "agent": {
      const code = await cmdAgent(rest);
      if (code !== 0) process.exit(code);
      return;
    }
    case "subscriptions":
      await cmdSubscriptions(rest);
      return;
    case "help":
    case "--help":
    case "-h":
      printUsage();
      return;
    default:
      console.error(`Unknown command: ${cmd}\n`);
      printUsage();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
