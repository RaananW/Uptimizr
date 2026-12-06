import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { LIMITS, type AnyEvent } from "@uptimizr/schema";
import type { CollectorConfig } from "../config.js";
import type { CollectorStore } from "../store.js";
import type { LiveBus, PresenceSnapshot } from "../liveBus.js";
import { mintLiveToken, mintSessionToken, type LiveTokenClaims } from "../liveToken.js";
import {
  allowRaw,
  bearerToken,
  refuseTokenScope,
  requireAnyToken,
  requireCapability,
  requireProjectToken,
} from "../auth.js";
import { createConnectionLimiter, type ConnectionLimiter } from "../connectionLimiter.js";

interface Options {
  store: CollectorStore;
  config: CollectorConfig;
  liveBus: LiveBus;
  /**
   * The collector-wide SSE connection budget (ADR §6). Shared with the
   * conditional-subscription stream (#311), which is the same kind of
   * held-open socket — one counter, so `LIVE_MAX_CONNECTIONS` means what it
   * says. Omitted in tests that build this plugin alone.
   */
  connections?: ConnectionLimiter;
}

const HEARTBEAT_MS = 15_000;
const tokenQuery = z.object({ token: z.string().min(1).optional() });
const streamQuery = tokenQuery.extend({
  /** Optional comma-separated event-type allow-list for the firehose. */
  types: z.string().max(512).optional(),
});

/**
 * Body of the token exchange. Strict, so a misspelled `sessionId` is a 400 and
 * never a token for the whole project.
 */
const tokenBody = z
  .strictObject({ sessionId: z.string().min(1).max(LIMITS.maxSessionIdLength).optional() })
  .nullish();

/**
 * The token of a live SSE request: `?token=` for an `EventSource`, which cannot
 * send headers (ADR 0032 §7), else `Authorization: Bearer`. The query parameter
 * wins because a proxy in front of the collector may set its own `Authorization`.
 */
export function sseToken(
  request: FastifyRequest<{ Querystring: { token?: string } }>,
): string | undefined {
  return request.query.token ?? bearerToken(request);
}

/** A presence snapshot cut down to one session, for a session token (ADR 0058 §5). */
function onlySession(snapshot: PresenceSnapshot, sessionId: string): PresenceSnapshot {
  const sessions = snapshot.sessions.filter((s) => s.sessionId === sessionId);
  return { activeSessions: sessions.length, activeVisitors: sessions.length, sessions };
}

/**
 * Reflect an allowed request `Origin` for a raw (hijacked) SSE response. The CORS
 * plugin sets `Access-Control-Allow-Origin` via `reply.header`, but SSE bypasses
 * Fastify's send path (`reply.raw.writeHead` + `reply.hijack`), so those headers
 * are never flushed. Without this, a cross-origin `EventSource` (e.g. the
 * dashboard on a different origin than the collector) is blocked by the browser.
 */
function sseCorsHeaders(request: FastifyRequest, config: CollectorConfig): Record<string, string> {
  const origin = request.headers.origin;
  if (typeof origin === "string" && config.corsOrigins.includes(origin)) {
    return { "access-control-allow-origin": origin, vary: "Origin" };
  }
  return {};
}

/** Open an SSE response on the raw socket. Returns a writer + a teardown hook. */
function openSse(
  request: FastifyRequest,
  reply: FastifyReply,
  config: CollectorConfig,
): { send: (data: string, event?: string) => void; comment: (text: string) => void } {
  reply.raw.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
    ...sseCorsHeaders(request, config),
  });
  // Defeat proxy buffering and prompt the browser to open the stream.
  reply.raw.write(": connected\n\n");
  reply.hijack();

  const send = (data: string, event?: string): void => {
    if (reply.raw.writableEnded) return;
    if (event) reply.raw.write(`event: ${event}\n`);
    reply.raw.write(`data: ${data}\n\n`);
  };
  const comment = (text: string): void => {
    if (!reply.raw.writableEnded) reply.raw.write(`: ${text}\n\n`);
  };
  void request;
  return { send, comment };
}

/** Whether this token may read raw events: both halves of the gate (ADR 0003 / ADR 0051 §7). */
function mayReadRaw(claims: LiveTokenClaims, config: CollectorConfig): boolean {
  return config.enableRawSessionRetention && claims.capabilities.includes("query:raw");
}

/**
 * What the project stream sends to a reader without raw access: that something
 * happened, when, and in which session and scene. Enough for the dashboard's
 * feed and refreshes. An allow-list, so a new event field can't widen it.
 */
function toActivitySignal(
  event: AnyEvent,
): Pick<AnyEvent, "type" | "sessionId" | "ts" | "sceneId"> {
  return { type: event.type, sessionId: event.sessionId, ts: event.ts, sceneId: event.sceneId };
}

/**
 * Live SSE endpoints (ADR 0032 §3): presence (aggregate, always on), the
 * project firehose (drives live dashboard updates), and the per-session
 * live-follow tail (gated by raw-session retention, like replay). All fan out
 * from the in-process bus and are bounded (ADR §6).
 */
export const liveRoutes: FastifyPluginAsync<Options> = async (app, options) => {
  const { store, config, liveBus } = options;
  const r = app.withTypeProvider<ZodTypeProvider>();
  const connections = options.connections ?? createConnectionLimiter(config.liveMaxConnections);

  /** Reserve a live connection slot, or send 503 when at capacity (ADR §6). */
  function acquireSlot(reply: FastifyReply): boolean {
    if (!connections.acquire()) {
      void reply.code(503).send({ error: "live connection limit reached" });
      return false;
    }
    return true;
  }

  // Server-to-server: exchange an API key for a short-lived live token (ADR §7).
  // The live feed is a read surface, so a `query`-capable key is required; the
  // key's full capability set rides along in the token so the per-session follow
  // below can enforce `query:raw` without the header `EventSource` cannot send.
  //
  // With a `sessionId`, the token reads that one session instead (ADR 0058 §5),
  // and the key must be allowed to read it itself. The response repeats the id,
  // so a backend can tell this answer from an older collector's, which ignores
  // the body and returns a token for the whole project.
  r.post("/api/v1/live/token", { schema: { body: tokenBody } }, async (req, reply) => {
    const resolved = await requireCapability(req, reply, store, "query");
    if (!resolved) return reply;
    const sessionId = req.body?.sessionId;
    if (sessionId !== undefined) {
      // Reads made with the token carry no key, so the mint is what is audited.
      req.auditParams = { sessionId };
      if (!allowRaw(reply, config, resolved.capabilities)) return reply;
      const minted = mintSessionToken(
        resolved.projectId,
        sessionId,
        config.liveTokenSecret,
        config.liveTokenTtlMs,
      );
      return reply.send({ ...minted, sessionId });
    }
    const { token, expiresAt } = mintLiveToken(
      resolved.projectId,
      resolved.capabilities,
      config.liveTokenSecret,
      config.liveTokenTtlMs,
    );
    return reply.send({ token, expiresAt });
  });

  // Aggregate presence: pushes a snapshot immediately, then on an interval that
  // doubles as the heartbeat. Privacy-safe → not gated by raw retention (ADR §3a).
  r.get("/api/v1/live/presence", { schema: { querystring: tokenQuery } }, (req, reply) => {
    const claims = requireAnyToken(reply, config, sseToken(req));
    if (!claims) return;
    const projectId = claims.projectId;
    if (!acquireSlot(reply)) return;

    const { send } = openSse(req, reply, config);
    const push = (): void => {
      const snapshot = liveBus.presence(projectId);
      const visible =
        claims.kind === "session" ? onlySession(snapshot, claims.sessionId) : snapshot;
      send(JSON.stringify(visible), "presence");
    };
    push();
    const timer = setInterval(push, config.livePresenceIntervalMs);

    req.raw.on("close", () => {
      clearInterval(timer);
      connections.release();
    });
  });

  // Project firehose: every arriving event (optionally filtered by type). Drives
  // the dashboard's in-place panel/feed updates (ADR §3). Full payloads need the
  // same two gates as one session's raw stream; other readers get a signal.
  r.get("/api/v1/live/stream", { schema: { querystring: streamQuery } }, (req, reply) => {
    const claims = requireProjectToken(reply, config, sseToken(req));
    if (!claims) return;
    const projectId = claims.projectId;
    if (!acquireSlot(reply)) return;

    const types = req.query.types
      ? new Set(
          req.query.types
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
        )
      : undefined;

    const { send, comment } = openSse(req, reply, config);
    const raw = mayReadRaw(claims, config);
    const sub = liveBus.subscribe({ projectId, types });
    const heartbeat = setInterval(() => comment("ping"), HEARTBEAT_MS);

    const pump = async (): Promise<void> => {
      for await (const event of sub) {
        send(JSON.stringify(raw ? event : toActivitySignal(event)), "event");
      }
    };
    void pump();

    req.raw.on("close", () => {
      clearInterval(heartbeat);
      sub.close();
      connections.release();
    });
  });

  // Per-session live-follow tail for live replay. Raw per-session data, so it
  // needs BOTH halves of the gate (ADR 0003 / ADR 0051 §7): raw-session
  // retention enabled on the collector AND `query:raw` on the key that minted
  // the token — identical to the historical replay timeline.
  r.get(
    "/api/v1/live/sessions/:id",
    { schema: { params: z.object({ id: z.string().min(1).max(128) }), querystring: tokenQuery } },
    (req, reply) => {
      const claims = requireAnyToken(reply, config, sseToken(req));
      if (!claims) return;
      const projectId = claims.projectId;
      const sessionId = req.params.id;
      if (claims.kind === "session" && claims.sessionId !== sessionId) {
        refuseTokenScope(reply);
        return;
      }
      // Only a `query:raw` key can mint a session token, so it stands for one.
      if (
        !allowRaw(reply, config, claims.kind === "session" ? ["query:raw"] : claims.capabilities)
      ) {
        return;
      }
      if (!acquireSlot(reply)) return;

      const { send, comment } = openSse(req, reply, config);
      const sub = liveBus.subscribe({ projectId, sessionId });

      for (const event of liveBus.recentForSession(projectId, sessionId)) {
        send(JSON.stringify(event), "event");
      }

      const heartbeat = setInterval(() => comment("ping"), HEARTBEAT_MS);
      const pump = async (): Promise<void> => {
        for await (const event of sub) send(JSON.stringify(event), "event");
      };
      void pump();

      req.raw.on("close", () => {
        clearInterval(heartbeat);
        sub.close();
        connections.release();
      });
    },
  );
};
