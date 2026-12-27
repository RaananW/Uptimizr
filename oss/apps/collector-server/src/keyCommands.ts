import type { ApiKeyRecord } from "@uptimizr/db";
import { describeCliStore, openCliStore, resolveCliStoreKind, type CliStore } from "./cliStore.js";
import { LOOKUP_CACHE_TTL_MS } from "./lookupCache.js";

const LIST_USAGE = "Usage: uptimizr list-keys [projectId]";
const REVOKE_USAGE = "Usage: uptimizr revoke-key <keyId> (see: uptimizr list-keys)";

/**
 * Refuse a command line that holds an API key. No command takes one, and messages
 * repeat arguments, such as an unknown project id.
 */
export function refusePastedKey(args: readonly string[]): void {
  if (args.some((arg) => arg.includes("utk_"))) {
    throw new Error(
      "That looks like an API key. Pass an id instead: `uptimizr list-keys` prints the ids " +
        "of keys and their projects.",
    );
  }
}

/**
 * The one id a key command takes, if given. Anything else is refused, because an
 * ignored argument would leave a key active, or revoke one, without a word about it.
 *
 * No message repeats an argument: it may be part of a pasted API key, and terminals
 * and CI jobs keep logs.
 */
function idArgument(args: readonly string[], usage: string): string | undefined {
  const [id, ...extra] = args;
  if (extra.length > 0 || id?.startsWith("-") || id?.trim() === "") {
    throw new Error(`Expected one id and no options.\n${usage}`);
  }
  return id;
}

/** Say which store this is, then open it. */
async function openStore(): Promise<CliStore> {
  console.error(`Store: ${describeCliStore()}`);
  try {
    return await openCliStore();
  } catch (error) {
    if (resolveCliStoreKind() !== "duckdb" || !/IO Error/i.test(String(error))) throw error;
    throw new Error(
      "Could not open the DuckDB file. Stop the collector if it is running: only one process can open the file.",
      { cause: error },
    );
  }
}

const unprintable = /[\p{Cc}\p{Cf}]/gu;

/** A stored label as one safe line: control and format characters could forge output. */
const printable = (text: string): string => text.replace(unprintable, "\uFFFD");

/** One line of JSON per value, with the characters `JSON.stringify` leaves raw escaped too. */
function printJson(value: unknown): void {
  const json = JSON.stringify(value).replace(unprintable, (char) =>
    Array.from(
      { length: char.length },
      (_, i) => `\\u${char.charCodeAt(i).toString(16).padStart(4, "0")}`,
    ).join(""),
  );
  process.stdout.write(`${json}\n`);
}

const nameOf = (key: ApiKeyRecord): string =>
  key.label ? printable(key.label) : `${key.keyPrefix}…`;

function summarizeKey(key: ApiKeyRecord): string {
  const limit = key.rateLimit
    ? `${key.rateLimit.max} requests / ${key.rateLimit.windowMs} ms`
    : "collector default";
  const label = key.label ? printable(key.label) : "(no label)";
  return (
    `${key.id}  ${key.keyPrefix}…  ${label}  [${key.capabilities.join(", ")}]\n` +
    `    project ${key.projectId} · rate limit: ${limit} · created ${key.createdAt.toISOString()}` +
    (key.revokedAt ? ` · REVOKED ${key.revokedAt.toISOString()}` : "")
  );
}

/**
 * `uptimizr list-keys [projectId]` — every API key in the store, or one project's.
 * An operator command like `new-key`: it opens the store directly and needs no key.
 * It can only show the stored prefix; the key itself was never stored.
 */
export async function cmdListKeys(args: readonly string[]): Promise<void> {
  const projectId = idArgument(args, LIST_USAGE);
  const db = await openStore();
  try {
    if (projectId !== undefined && !(await db.getProject(projectId))) {
      throw new Error("No project with that id in this store.");
    }
    const keys = await db.listApiKeys(projectId);
    for (const key of keys) console.error(summarizeKey(key));
    if (keys.length === 0) console.error("No API keys.");
    printJson(keys);
  } finally {
    await db.close();
  }
}

/** `uptimizr revoke-key <keyId>` — revoke a key by its id. Safe to repeat. */
export async function cmdRevokeKey(args: readonly string[]): Promise<void> {
  const id = idArgument(args, REVOKE_USAGE);
  if (id === undefined) throw new Error(REVOKE_USAGE);
  const db = await openStore();
  try {
    const keys = await db.listApiKeys();
    const before = keys.find((key) => key.id === id);
    if (!before) {
      throw new Error("No API key with that id in this store. See: uptimizr list-keys");
    }
    const key = await db.revokeApiKey(id);
    if (!key?.revokedAt) throw new Error(`API key ${before.id} was not revoked. Try again.`);

    if (before.revokedAt) {
      console.error(
        `API key ${key.id} (${nameOf(key)}) was already revoked at ${key.revokedAt.toISOString()}`,
      );
    } else {
      console.error(`✓ API key ${key.id} (${nameOf(key)}) is revoked`);
      // With DuckDB no collector can be running: this command has the file open.
      if (resolveCliStoreKind() !== "duckdb") {
        console.error(
          `  A running collector may still accept it for up to ${LOOKUP_CACHE_TTL_MS / 1000} seconds.`,
        );
      }
      const active = keys.some(
        (other) => other.projectId === key.projectId && other.id !== key.id && !other.revokedAt,
      );
      if (!active) {
        console.error(
          `  It was the last active key of project ${key.projectId}. ` +
            "Create another with: uptimizr new-key <projectId>",
        );
      }
    }
    printJson(key);
  } finally {
    await db.close();
  }
}
