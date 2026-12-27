import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashApiKey, type ResolvedApiKey } from "@uptimizr/db";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { LOOKUP_CACHE_TTL_MS, withLookupCache } from "../lookupCache.js";
import { createMemoryStore } from "../memoryStore.js";

const KEY: ResolvedApiKey = {
  projectId: "p1",
  keyId: "k1",
  capabilities: ["query"],
  label: null,
  rateLimit: null,
};

function setup() {
  const resolveApiKey = vi.fn(async (key: string) => (key === "utk_good" ? KEY : null));
  const projectExists = vi.fn(async (id: string) => id === "p1");
  const base = createMemoryStore({ projectId: "p1", apiKey: "utk_good" });
  const store = { ...base, resolveApiKey, projectExists };
  return { store, resolveApiKey, projectExists };
}

describe("withLookupCache", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reuses a key and a project until the TTL passes", async () => {
    const { store, resolveApiKey, projectExists } = setup();
    const cache = withLookupCache(store);
    const lookUp = async () => {
      expect(await cache.resolveApiKey("utk_good")).toEqual(KEY);
      expect(await cache.projectExists("p1")).toBe(true);
    };

    await lookUp();
    vi.advanceTimersByTime(LOOKUP_CACHE_TTL_MS - 1);
    await lookUp();
    expect(resolveApiKey).toHaveBeenCalledTimes(1);
    expect(projectExists).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await lookUp();
    expect(resolveApiKey).toHaveBeenCalledTimes(2);
    expect(projectExists).toHaveBeenCalledTimes(2);
  });

  it("stops accepting a revoked key once the TTL passes", async () => {
    const { store, resolveApiKey } = setup();
    const cache = withLookupCache(store);
    await cache.resolveApiKey("utk_good");
    resolveApiKey.mockResolvedValue(null);

    expect(await cache.resolveApiKey("utk_good")).toEqual(KEY);
    vi.advanceTimersByTime(LOOKUP_CACHE_TTL_MS);
    expect(await cache.resolveApiKey("utk_good")).toBeNull();
  });

  it("stops accepting a revoked key on time when the system clock moves back", async () => {
    const { store, resolveApiKey } = setup();
    const cache = withLookupCache(store);
    await cache.resolveApiKey("utk_good");
    resolveApiKey.mockResolvedValue(null);

    vi.setSystemTime(Date.now() - 3_600_000);
    vi.advanceTimersByTime(LOOKUP_CACHE_TTL_MS);
    expect(await cache.resolveApiKey("utk_good")).toBeNull();
  });

  it("holds a key by its hash, never in plain text", async () => {
    const { store } = setup();
    const cache = withLookupCache(store);
    const set = vi.spyOn(Map.prototype, "set");
    await cache.resolveApiKey("utk_good");
    const cacheKeys = set.mock.calls.map(([key]) => key as unknown);
    set.mockRestore();
    expect(cacheKeys).toEqual([hashApiKey("utk_good")]);
  });

  it("counts the TTL from the start of a slow lookup", async () => {
    const { store, resolveApiKey } = setup();
    let answer: (value: ResolvedApiKey) => void = () => {};
    resolveApiKey.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const cache = withLookupCache(store);
    const slow = cache.resolveApiKey("utk_good");
    vi.advanceTimersByTime(LOOKUP_CACHE_TTL_MS);
    answer(KEY);
    await slow;

    await cache.resolveApiKey("utk_good");
    expect(resolveApiKey).toHaveBeenCalledTimes(2);
  });

  it("does not remember an unknown project or key", async () => {
    const { store, resolveApiKey, projectExists } = setup();
    const cache = withLookupCache(store);
    expect(await cache.projectExists("new")).toBe(false);
    expect(await cache.resolveApiKey("utk_new")).toBeNull();

    // Both are created a moment later, within the TTL.
    projectExists.mockResolvedValue(true);
    resolveApiKey.mockResolvedValue(KEY);
    expect(await cache.projectExists("new")).toBe(true);
    expect(await cache.resolveApiKey("utk_new")).toEqual(KEY);
  });

  it("does not remember a failed lookup", async () => {
    const { store, projectExists } = setup();
    projectExists.mockRejectedValueOnce(new Error("database is down"));
    const cache = withLookupCache(store);
    await expect(cache.projectExists("p1")).rejects.toThrow("database is down");
    expect(await cache.projectExists("p1")).toBe(true);
  });

  it("keeps keys apart, and shares one lookup between concurrent requests", async () => {
    const { store, resolveApiKey } = setup();
    const cache = withLookupCache(store);
    const answers = await Promise.all([
      cache.resolveApiKey("utk_good"),
      cache.resolveApiKey("utk_good"),
      cache.resolveApiKey("utk_bad"),
    ]);
    expect(answers).toEqual([KEY, KEY, null]);
    expect(resolveApiKey).toHaveBeenCalledTimes(2);
  });

  it("never mints a live token for a key that was just revoked", async () => {
    const { store, resolveApiKey } = setup();
    const config = loadConfig({ VISITOR_HASH_SECRET: "secret", AUDIT_RETENTION_DAYS: "0" });
    const app = await buildApp({ store, config });
    const headers = { "x-api-key": "utk_good" };
    const read = () => app.inject({ url: "/api/v1/whoami", headers });
    const mint = () => app.inject({ method: "POST", url: "/api/v1/live/token", headers });

    expect((await read()).statusCode).toBe(200);
    expect((await mint()).statusCode).toBe(200);
    resolveApiKey.mockResolvedValue(null);

    // Reads may still use the remembered key; a token would outlive it.
    expect((await read()).statusCode).toBe(200);
    expect((await mint()).statusCode).toBe(401);
    await app.close();
  });

  it("serves a dashboard's requests and ingest batches with one lookup each", async () => {
    const { store, resolveApiKey, projectExists } = setup();
    const config = loadConfig({ VISITOR_HASH_SECRET: "secret", AUDIT_RETENTION_DAYS: "0" });
    const app = await buildApp({ store, config });
    const event = { type: "frame_perf", sessionId: "s1", ts: 1, sdkVersion: "1", fps: 60 };
    for (let i = 0; i < 5; i += 1) {
      const read = await app.inject({ url: "/api/v1/perf", headers: { "x-api-key": "utk_good" } });
      expect(read.statusCode).toBe(200);
      const ingest = await app.inject({
        method: "POST",
        url: "/api/v1/collect",
        payload: { events: [{ ...event, projectId: "p1" }] },
      });
      expect(ingest.statusCode).toBe(200);
    }
    expect(resolveApiKey).toHaveBeenCalledTimes(1);
    expect(projectExists).toHaveBeenCalledTimes(1);
    await app.close();
  });
});
