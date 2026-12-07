import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { AnyEvent } from "@uptimizr/schema";
import type { AgentAuditInput, ResolvedApiKey } from "@uptimizr/db";
import { buildApp } from "../app.js";
import { loadConfig, type CollectorConfig } from "../config.js";
import type { CollectorStore } from "../store.js";
import { mintLiveToken, mintSessionToken } from "../liveToken.js";

/**
 * Tokens that read one session (ADR 0058 §5): the route table of the session
 * replay plan, one test per cell, plus a sweep over every other route.
 */

const SECRET = "test-live-secret";
const ORIGIN = "https://app.example";

const config: CollectorConfig = {
  ...loadConfig({ VISITOR_HASH_SECRET: "test-secret" }),
  corsOrigins: [ORIGIN],
  liveTokenSecret: SECRET,
  enableRawSessionRetention: true,
  livePresenceIntervalMs: 50,
  rateLimitMax: 10_000,
};

const key = (keyId: string, capabilities: ResolvedApiKey["capabilities"]): ResolvedApiKey => ({
  projectId: "p1",
  keyId,
  capabilities,
  label: null,
  rateLimit: null,
});
const KEYS: Record<string, ResolvedApiKey> = {
  "query-key": key("k-query", ["query"]),
  "raw-key": key("k-raw", ["query", "query:raw"]),
  "ingest-key": key("k-ingest", ["ingest"]),
};

const event = (sessionId: string): AnyEvent =>
  ({ type: "session_start", projectId: "p1", sessionId, ts: 1, sdkVersion: "1.0.0" }) as AnyEvent;

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

interface Harness {
  app: FastifyInstance;
  base: string;
  audit: AgentAuditInput[];
  reads: string[];
}

async function boot(overrides: Partial<CollectorConfig> = {}): Promise<Harness> {
  const audit: AgentAuditInput[] = [];
  const reads: string[] = [];
  const store = {
    resolveApiKey: async (k: string) => KEYS[k] ?? null,
    recordAudit: async (entry: AgentAuditInput) => void audit.push(entry),
    pruneAudit: async () => {},
    projectExists: async () => true,
    insertEvents: async () => {},
    getSessionEvents: async (projectId: string, id: string) => {
      reads.push(`${projectId}/${id}`);
      return [event(id)];
    },
    streamSessionEvents: async function* (projectId: string, id: string) {
      reads.push(`${projectId}/${id}`);
      yield event(id);
    },
  } as unknown as CollectorStore;
  const app = await buildApp({ store, config: { ...config, ...overrides } });
  apps.push(app);
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return { app, base: `http://127.0.0.1:${address.port}`, audit, reads };
}

const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });
const sessionToken = (id = "s1", ttl = 60_000): string =>
  mintSessionToken("p1", id, SECRET, ttl).token;
const projectToken = (): string =>
  mintLiveToken("p1", ["query", "query:raw"], SECRET, 60_000).token;

/** Open a stream and return its status with the first `data:` payload of a 200. */
async function firstFrame(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; data: Record<string, unknown> }> {
  const abort = new AbortController();
  const res = await fetch(url, { headers, signal: abort.signal });
  if (res.status !== 200 || !res.body) {
    return { status: res.status, data: (await res.json()) as Record<string, unknown> };
  }
  const reader = res.body.getReader();
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error("stream ended without data");
    text += new TextDecoder().decode(value);
    const match = /^data: ?(.*)\n\n/m.exec(text);
    if (match) {
      abort.abort();
      return { status: 200, data: JSON.parse(match[1]!) as Record<string, unknown> };
    }
  }
}

async function ingest(base: string, ...sessionIds: string[]): Promise<void> {
  const res = await fetch(`${base}/api/v1/collect`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      schemaVersion: "1.0",
      events: sessionIds.map((id) => ({ ...event(id), ts: Date.now() })),
    }),
  });
  expect(res.status).toBeLessThan(300);
}

describe("minting a session token", () => {
  const mint = (app: FastifyInstance, apiKey: string, payload?: object) =>
    app.inject({
      method: "POST",
      url: "/api/v1/live/token",
      headers: { "x-api-key": apiKey },
      ...(payload ? { payload } : {}),
    });

  it("returns a working token and repeats the session id", async () => {
    const { app } = await boot();
    const res = await mint(app, "raw-key", { sessionId: "s1" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { token: string; expiresAt: number; sessionId: string };
    expect(body.sessionId).toBe("s1");
    expect(body.expiresAt).toBeGreaterThan(Date.now());
    const read = await app.inject({
      url: "/api/v1/sessions/s1/events",
      headers: bearer(body.token),
    });
    expect(read.statusCode).toBe(200);
  });

  it("audits the mint with its session id", async () => {
    const { app, audit } = await boot();
    await mint(app, "raw-key", { sessionId: "s1" });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ keyId: "k-raw", toolOrPath: "/api/v1/live/token" });
    expect(String(audit[0]!.params)).toContain('"s1"');
  });

  it("needs query:raw and raw retention", async () => {
    const on = await boot();
    const lacking = await mint(on.app, "query-key", { sessionId: "s1" });
    expect(lacking.statusCode).toBe(403);
    expect(lacking.json()).toMatchObject({ code: "missing_capability" });

    const off = await boot({ enableRawSessionRetention: false });
    const disabled = await mint(off.app, "raw-key", { sessionId: "s1" });
    expect(disabled.statusCode).toBe(403);
    expect(disabled.json()).toMatchObject({ code: "retention_off" });
  });

  it("never answers a malformed request with a project token", async () => {
    const { app } = await boot();
    for (const payload of [
      { sessionId: "" },
      { sessionId: 1 },
      { sessionId: null },
      { session: "s1" },
      { sessionID: "s1" },
      { sessionId: "x".repeat(129) },
      ["s1"],
      { sessionId: "s1 " },
      {}, // what JSON.stringify makes of an undefined sessionId
    ]) {
      const res = await mint(app, "raw-key", payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
  });

  it("still mints a project token without a body", async () => {
    const { app } = await boot();
    const res = await mint(app, "query-key");
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.json() as object).sort()).toEqual(["expiresAt", "token"]);
    expect(res.headers["cache-control"]).toBe("no-store");
  });
});

describe("streams opened with a session token", () => {
  let clients = new AbortController();
  afterEach(() => {
    clients.abort();
    clients = new AbortController();
  });
  const open = (base: string, path: string, token: string) =>
    fetch(`${base}/api/v1/live/${path}`, { headers: bearer(token), signal: clients.signal });

  it("end when the token expires, and give their place back", async () => {
    const { base } = await boot({ liveMaxConnections: 2 });
    // Long enough that a busy machine still opens both streams before the tokens expire.
    const ttl = 2_000;
    for (const path of ["sessions/s1", "presence"]) {
      const streams = await Promise.all([
        open(base, path, sessionToken("s1", ttl)),
        open(base, path, sessionToken("s1", ttl)),
      ]);
      expect(streams.map((res) => res.status)).toEqual([200, 200]);
      // Resolves at the end of the stream. One that never ends runs into the test's time limit.
      await Promise.all(streams.map((res) => res.text()));
    }
  }, 30_000);

  it("stay open when the token lives longer than a timer can count", async () => {
    const { base } = await boot();
    const res = await open(base, "sessions/s1", sessionToken("s1", 2 ** 33));
    const ended = res.text().then(
      () => true,
      () => true,
    );
    const waited = new Promise((resolve) => setTimeout(() => resolve(false), 200));
    expect(await Promise.race([ended, waited])).toBe(false);
  });

  it("are limited per session, and leave room for the dashboard", async () => {
    const { base } = await boot({ liveMaxConnections: 40 });
    const count = async (id: string, n: number): Promise<number> => {
      const all = await Promise.all(
        Array.from({ length: n }, () => open(base, `sessions/${id}`, sessionToken(id))),
      );
      return all.filter((res) => res.status === 200).length;
    };
    expect(await count("s1", 25)).toBe(20);
    expect(await count("s2", 25)).toBe(10); // 30 of the 40 in total
    expect((await open(base, "stream", projectToken())).status).toBe(200);
  });
});

describe("GET /api/v1/sessions/:id/events", () => {
  const url = "/api/v1/sessions/s1/events";

  it("reads the token's own session, as JSON and NDJSON", async () => {
    const { app, reads } = await boot();
    const json = await app.inject({ url, headers: bearer(sessionToken()) });
    expect(json.json()).toEqual([event("s1")]);
    expect(json.headers["cache-control"]).toBe("private, no-store");
    const ndjson = await app.inject({
      url: `${url}?format=ndjson`,
      headers: bearer(sessionToken()),
    });
    expect(JSON.parse(ndjson.body.trim())).toEqual(event("s1"));
    expect(reads).toEqual(["p1/s1", "p1/s1"]);
  });

  it("refuses another session, a project token, and reads nothing", async () => {
    const { app, reads } = await boot();
    for (const token of [sessionToken("s2"), projectToken()]) {
      const res = await app.inject({ url, headers: bearer(token) });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: "token_scope" });
    }
    expect(reads).toEqual([]);
  });

  it("does not take a token from the URL", async () => {
    const { app } = await boot();
    const res = await app.inject({ url: `${url}?token=${sessionToken()}` });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: "unauthorized" });
  });

  it("tells an expired token from an invalid one", async () => {
    const { app } = await boot();
    const expired = await app.inject({ url, headers: bearer(sessionToken("s1", -1)) });
    expect(expired.statusCode).toBe(401);
    expect(expired.json()).toMatchObject({ code: "token_expired" });
    const invalid = await app.inject({ url, headers: bearer("s1.abc.def") });
    expect(invalid.statusCode).toBe(401);
    expect(invalid.json()).toMatchObject({ code: "token_invalid" });
  });

  it("is refused once raw retention is switched off", async () => {
    const { app } = await boot({ enableRawSessionRetention: false });
    const res = await app.inject({ url, headers: bearer(sessionToken()) });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "retention_off" });
  });

  it("judges a request that also sends a key by the key", async () => {
    const { app } = await boot();
    const withKey = (apiKey: string, token: string) =>
      app.inject({ url, headers: { ...bearer(token), "x-api-key": apiKey } });
    expect((await withKey("raw-key", "a-proxy-token")).statusCode).toBe(200);
    expect((await withKey("query-key", sessionToken())).statusCode).toBe(403);
  });
});

describe("the live routes", () => {
  it("follows only the token's own session, from the header or the URL", async () => {
    const { base } = await boot();
    await ingest(base, "s1", "s2");
    const own = `${base}/api/v1/live/sessions/s1`;
    expect((await firstFrame(own, bearer(sessionToken()))).data.sessionId).toBe("s1");
    expect((await firstFrame(`${own}?token=${sessionToken()}`)).data.sessionId).toBe("s1");
    const other = await firstFrame(`${base}/api/v1/live/sessions/s2`, bearer(sessionToken()));
    expect(other).toMatchObject({ status: 403, data: { code: "token_scope" } });
  });

  it("shows only the token's own session in presence", async () => {
    const { base } = await boot();
    await ingest(base, "s1", "s2");
    const url = `${base}/api/v1/live/presence`;
    const own = await firstFrame(url, bearer(sessionToken()));
    expect(own.data).toMatchObject({
      activeSessions: 1,
      activeVisitors: 1,
      sessions: [{ sessionId: "s1" }],
    });
    const gone = await firstFrame(url, bearer(sessionToken("not-live")));
    expect(gone.data).toEqual({ activeSessions: 0, activeVisitors: 0, sessions: [] });
    const all = await firstFrame(`${url}?token=${projectToken()}`);
    expect(all.data.activeSessions).toBe(2);
  });

  it("refuses the project stream and the subscription stream", async () => {
    const { app } = await boot();
    for (const path of ["/api/v1/live/stream", "/api/v1/subscriptions/stream"]) {
      for (const request of [
        { url: path, headers: bearer(sessionToken()) },
        { url: `${path}?token=${sessionToken()}` },
      ]) {
        const res = await app.inject(request);
        expect(res.statusCode, path).toBe(403);
        expect(res.json(), path).toMatchObject({ code: "token_scope" });
      }
    }
  });

  it("prefers ?token= over an Authorization header a proxy may have added", async () => {
    const { base } = await boot();
    const url = `${base}/api/v1/live/presence?token=${projectToken()}`;
    expect((await firstFrame(url, bearer("a-proxy-token"))).status).toBe(200);
  });

  it("lets a browser on an allowed origin send the header", async () => {
    const { app } = await boot();
    for (const url of ["/api/v1/sessions/s1/events", "/api/v1/live/sessions/s1"]) {
      const res = await app.inject({
        method: "OPTIONS",
        url,
        headers: {
          origin: ORIGIN,
          "access-control-request-method": "GET",
          "access-control-request-headers": "authorization",
        },
      });
      expect(res.headers["access-control-allow-origin"], url).toBe(ORIGIN);
      expect(String(res.headers["access-control-allow-headers"]), url).toContain("authorization");
    }
  });
});

describe("every other route", () => {
  it("refuses a session token", async () => {
    const { app, reads } = await boot();
    const document = (await app.inject({ url: "/api/v1/openapi.json" })).json() as {
      paths: Record<string, Record<string, { security?: unknown[] }>>;
    };
    const covered = new Set([
      "/api/v1/sessions/{id}/events",
      "/api/v1/live/sessions/{id}",
      "/api/v1/live/presence",
    ]);
    const accepted: string[] = [];
    let checked = 0;
    for (const [path, methods] of Object.entries(document.paths)) {
      if (covered.has(path)) continue;
      for (const [method, operation] of Object.entries(methods)) {
        // Public by design: ingestion and the self-description routes.
        if (operation.security?.length === 0) continue;
        const res = await app.inject({
          method: method.toUpperCase() as "GET",
          url: path.replaceAll(/\{[^}]+\}/g, "s1"),
          headers: bearer(sessionToken()),
          ...(method === "get" || method === "delete" ? {} : { payload: {} }),
        });
        checked += 1;
        // 400 is a request rejected before authentication, so nothing was read.
        if (![400, 401, 403].includes(res.statusCode)) {
          accepted.push(`${method} ${path} → ${res.statusCode}`);
        }
      }
    }
    expect(accepted).toEqual([]);
    expect(checked).toBeGreaterThan(50);
    expect(reads).toEqual([]);
  });
});
