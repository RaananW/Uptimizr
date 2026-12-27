import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { LIMITS, type AnyEvent } from "@uptimizr/schema";
import type { CollectorConfig } from "../config.js";
import type { CollectorStore } from "../store.js";
import type { LiveBus, PresenceSnapshot } from "../liveBus.js";
import {
  mintLiveToken,
  mintSessionToken,
  type LiveTokenClaims,
  type SessionTokenClaims,
} from "../liveToken.js";
import {
  allowRaw,
  bearerToken,
  refuseTokenScope,
  requireAnyToken,
  requireCapability,
  requireProjectToken,
} from "../auth.js";
import {
  createConnectionLimiter,
  createSessionBudget,
  type ConnectionLimiter,
} from "../connectionLimiter.js";
import { openSse, type SseStream } from "../sse.js";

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
 * Body of the token exchange: none for a project token, or the session to read.
 * A body must name its session, so a misspelled or undefined `sessionId`, which
 * `JSON.stringify` drops, is a 400 and never a token for the whole project.
 */
const tokenBody = z
  .strictObject({
    sessionId: z
      .string()
      .min(1)
      .max(LIMITS.maxSessionIdLength)
      // SQL Server ignores trailing spaces, so "a " would read session "a".
      .refine((id) => id === id.trimEnd(), "must not end with whitespace"),
  })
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
  const sessionConnections = createSessionBudget(connections.max);

  /**
   * Open a stream, or send 503 when at capacity (ADR §6). Pass the claims of a
   * session token: those are for visitors' browsers, so they share a smaller
   * budget, and their streams end when the token does.
   */
  function openStream(
    req: FastifyRequest,
    reply: FastifyReply,
    session: SessionTokenClaims | null,
  ): SseStream | null {
    const budgetKey = session && JSON.stringify([session.projectId, session.sessionId]);
    if ((budgetKey !== null && !sessionConnections.hasRoom(budgetKey)) || !connections.acquire()) {
      void reply.code(503).send({ error: "live connection limit reached" });
      return null;
    }
    if (budgetKey !== null) sessionConnections.add(budgetKey);

    const stream = openSse(req, reply, config);
    stream.onClose(() => {
      connections.release();
      if (budgetKey !== null) sessionConnections.remove(budgetKey);
    });
    if (session) stream.endAt(session.expiresAt);
    return stream;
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
  const tokenRoute = { schema: { body: tokenBody }, config: { freshKey: true } };
  r.post("/api/v1/live/token", tokenRoute, async (req, reply) => {
    const resolved = await requireCapability(req, reply, store, "query");
    if (!resolved) return reply;
    reply.header("cache-control", "no-store");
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
    const stream = openStream(req, reply, claims.kind === "session" ? claims : null);
    if (!stream) return;

    const push = (): void => {
      const snapshot = liveBus.presence(projectId);
      const visible =
        claims.kind === "session" ? onlySession(snapshot, claims.sessionId) : snapshot;
      stream.post(JSON.stringify(visible), "presence");
    };
    push();
    const timer = setInterval(push, config.livePresenceIntervalMs);

    stream.onClose(() => clearInterval(timer));
  });

  // Project firehose: every arriving event (optionally filtered by type). Drives
  // the dashboard's in-place panel/feed updates (ADR §3). Full payloads need the
  // same two gates as one session's raw stream; other readers get a signal.
  r.get("/api/v1/live/stream", { schema: { querystring: streamQuery } }, (req, reply) => {
    const claims = requireProjectToken(reply, config, sseToken(req));
    if (!claims) return;
    const projectId = claims.projectId;
    const stream = openStream(req, reply, null);
    if (!stream) return;

    const types = req.query.types
      ? new Set(
          req.query.types
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
        )
      : undefined;

    const raw = mayReadRaw(claims, config);
    const sub = liveBus.subscribe({ projectId, types });
    const heartbeat = setInterval(() => stream.comment("ping"), HEARTBEAT_MS);

    const pump = async (): Promise<void> => {
      for await (const event of sub) {
        await stream.send(JSON.stringify(raw ? event : toActivitySignal(event)), "event");
      }
    };
    void pump();

    stream.onClose(() => {
      clearInterval(heartbeat);
      sub.close();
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
      const stream = openStream(req, reply, claims.kind === "session" ? claims : null);
      if (!stream) return;

      const sub = liveBus.subscribe({ projectId, sessionId });
      const recent = liveBus.recentForSession(projectId, sessionId);

      const heartbeat = setInterval(() => stream.comment("ping"), HEARTBEAT_MS);
      const pump = async (): Promise<void> => {
        for (const event of recent) await stream.send(JSON.stringify(event), "event");
        for await (const event of sub) {
          // The client was too slow and missed events. Replay needs all of them, so
          // let it connect again and load what it missed.
          if (sub.dropped > 0) return stream.end();
          await stream.send(JSON.stringify(event), "event");
        }
      };
      void pump();

      stream.onClose(() => {
        clearInterval(heartbeat);
        sub.close();
      });
    },
  );
};
