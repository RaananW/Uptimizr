import type { FastifyReply, FastifyRequest } from "fastify";
import type { ApiKeyCapability, MetadataAuthorKind, ResolvedApiKey } from "@uptimizr/db";
import type { CollectorConfig } from "./config.js";
import type { CollectorStore } from "./store.js";
import { readLiveToken, type LiveTokenClaims, type LiveTokenResult } from "./liveToken.js";

/**
 * Request-boundary authentication and capability checks for the collector
 * (#309, ADR 0051 §7).
 *
 * A key resolves to a **capability set**, not a single capability, so the same
 * plumbing serves reads (`query`), raw per-session access (`query:raw`, which
 * additionally requires `ENABLE_RAW_SESSION_RETENTION` — ADR 0003) and the
 * metadata write path (`annotate`, whose endpoints arrive with #310).
 *
 * Resolution happens once per request, in an `onRequest` hook, so that:
 *
 * 1. the rate limiter can key on the API key id and honour the key's own
 *    per-key budget before any handler runs, and
 * 2. handlers and the audit hook read the already-resolved key instead of
 *    hitting the metadata store again.
 */

declare module "fastify" {
  interface FastifyContextConfig {
    /** Look this route's API key up in the store, past the lookup cache (ADR 0062). */
    freshKey?: boolean;
  }
  interface FastifyRequest {
    /**
     * What this request's `x-api-key` resolved to, or `null` when
     * unauthenticated. This is the key's **record** — project, key id,
     * capabilities, rate limit — and deliberately never the key itself, which
     * is read from the header and discarded.
     */
    resolvedKey: ResolvedApiKey | null;
    /** Rows in the response body, when it serialized to an array (audit log). */
    auditRowCount: number | null;
    /**
     * What the audit log should record as this request's parameters, when the
     * querystring is not the whole story. `POST /api/v1/query` carries its
     * query in the body (ADR 0051 §3), so without this the audit trail would
     * show a bare path and nothing about what was asked for.
     */
    auditParams: unknown;
  }
}

/** Header a first-party UI sets to identify itself (see `isDashboardRequest`). */
export const CLIENT_HEADER = "x-uptimizr-client";

/**
 * Whether this request is "the dashboard's own session" — the requests the
 * audit log deliberately skips so an agent's activity is not buried under a
 * dashboard's panel refreshes.
 *
 * It is identified by the `x-uptimizr-client: dashboard` header that
 * `@uptimizr/react`'s `CollectorApi` sets by default; the in-browser assistant
 * and any other agent client send a different value (or none) and are audited.
 *
 * This is a **volume filter, not a security boundary**: anyone holding the key
 * could send the header, and anyone holding the key can already do everything
 * the key allows. Set `AUDIT_DASHBOARD_REQUESTS=1` to record every
 * authenticated request without exception.
 */
export function isDashboardRequest(request: FastifyRequest): boolean {
  return request.headers[CLIENT_HEADER] === "dashboard";
}

/** The route the bearer-header alias below is accepted on, and only that one. */
export const MCP_ROUTE_URL = "/mcp";

/**
 * Accept `Authorization: Bearer <key>` as an alias for `x-api-key` **on the
 * hosted MCP route only** (ADR 0051 §7, design sketch §G.1).
 *
 * MCP clients configure a remote server as a URL plus headers and send the
 * bearer form the MCP specification describes; the rest of the collector has
 * always used `x-api-key`. Normalising one into the other here — in the same
 * `onRequest` hook, *before* {@link attachApiKey} — keeps exactly one
 * key-resolution path, so the capability check, the audit row and the per-key
 * rate-limit bucket all work for a bearer-authenticated MCP client too.
 *
 * Scoped to `/mcp` on purpose: this is an alias for one route, not a new
 * site-wide authentication scheme. An explicit `x-api-key` always wins, and a
 * malformed or empty bearer value is ignored rather than rejected, so the usual
 * "no key → 401" path handles it.
 */
export function normalizeMcpBearer(request: FastifyRequest): void {
  if (request.routeOptions.url !== MCP_ROUTE_URL) return;
  const existing = request.headers["x-api-key"];
  if (typeof existing === "string" && existing.length > 0) return;
  const authorization = request.headers.authorization;
  if (typeof authorization !== "string") return;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(authorization.trim());
  if (match) request.headers["x-api-key"] = match[1];
}

/**
 * Who a metadata write (#310, ADR 0051 §5) is attributed to.
 *
 * It reuses the surface marker the audit log already distinguishes on rather
 * than inventing a second notion of "who": the dashboard's own session is a
 * **person** clicking in a UI, and everything else holding an `annotate` key —
 * an MCP client, the in-browser assistant writing up its own answer, a
 * scheduled report — is an **agent**.
 *
 * It is derived from the request, never read from the payload, so a stored row
 * cannot claim an authorship its writer did not send. Like the audit filter it
 * is an honest label, not a security boundary.
 */
export function metadataAuthorKind(request: FastifyRequest): MetadataAuthorKind {
  return isDashboardRequest(request) ? "user" : "agent";
}

/**
 * Resolve the request's `x-api-key` into {@link FastifyRequest.resolvedKey}.
 * Never replies and never throws: an absent, unknown or revoked key simply
 * leaves `resolvedKey` null, and the helpers below turn that into a 401.
 */
export async function attachApiKey(request: FastifyRequest, store: CollectorStore): Promise<void> {
  const header = request.headers["x-api-key"];
  if (typeof header !== "string" || header.length === 0) return;
  try {
    request.resolvedKey = await store.resolveApiKey(header);
  } catch (err) {
    request.log.warn({ err }, "api key resolution failed");
  }
}

/**
 * Machine-readable reason in a 401 or 403 body, next to the human-readable
 * `error` (ADR 0058 §6). Clients branch on this; `error` is for people.
 */
export const REFUSAL_CODES = [
  "unauthorized",
  "missing_capability",
  "retention_off",
  "token_invalid",
  "token_expired",
  "token_scope",
] as const;
export type RefusalCode = (typeof REFUSAL_CODES)[number];

/** Answer 401 or 403 with both the text and the code. */
export function refuse(
  reply: FastifyReply,
  status: 401 | 403,
  code: RefusalCode,
  error: string,
): FastifyReply {
  return reply.code(status).send({ error, code });
}

/** The 403 body for each capability a request can be refused for. */
const CAPABILITY_REFUSALS: Record<ApiKeyCapability, string> = {
  query: "api key not permitted to read",
  "query:raw": "api key not permitted to read raw session data",
  annotate: "api key not permitted to write metadata",
  ingest: "api key not permitted to ingest",
};

/**
 * Require an authenticated key holding `capability`. Sends a 401 (no/invalid
 * key) or 403 (key lacks the capability) and returns `null` on refusal.
 *
 * Reads are always scoped to the authenticated project — a client-supplied
 * project id is never trusted.
 */
export async function requireCapability(
  request: FastifyRequest,
  reply: FastifyReply,
  store: CollectorStore,
  capability: ApiKeyCapability,
): Promise<ResolvedApiKey | null> {
  const header = request.headers["x-api-key"];
  if (typeof header !== "string" || header.length === 0) {
    await refuse(reply, 401, "unauthorized", "missing api key");
    return null;
  }
  // The `onRequest` hook has normally resolved this already; fall back to a
  // direct lookup so the helper is usable from a plugin registered without it.
  if (!request.resolvedKey) await attachApiKey(request, store);
  const resolved = request.resolvedKey;
  if (!resolved) {
    await refuse(reply, 401, "unauthorized", "invalid api key");
    return null;
  }
  if (!resolved.capabilities.includes(capability)) {
    await refuse(reply, 403, "missing_capability", CAPABILITY_REFUSALS[capability]);
    return null;
  }
  return resolved;
}

/**
 * The two gates on raw per-session data (ADR 0003 / ADR 0051 §7): raw-session
 * retention on the collector and `query:raw` on the key. Sends the 403 and
 * returns `false` when either is missing.
 */
export function allowRaw(
  reply: FastifyReply,
  config: CollectorConfig,
  capabilities: readonly ApiKeyCapability[],
): boolean {
  if (!config.enableRawSessionRetention) {
    void refuse(reply, 403, "retention_off", "raw session retention is disabled");
    return false;
  }
  if (!capabilities.includes("query:raw")) {
    void refuse(reply, 403, "missing_capability", CAPABILITY_REFUSALS["query:raw"]);
    return false;
  }
  return true;
}

/** The token in `Authorization: Bearer <token>`, if the request carries one. */
export function bearerToken(request: FastifyRequest): string | undefined {
  const match = /^Bearer[ \t]+(\S+)$/i.exec(request.headers.authorization?.trim() ?? "");
  return match?.[1];
}

/**
 * Verify a live token of **either** kind, for the few routes a session token may
 * read. Sends the 401 and returns `null` when it is missing, invalid or expired.
 * The caller must check `kind` and the session id; every other route uses
 * {@link requireProjectToken}.
 */
export function requireAnyToken(
  reply: FastifyReply,
  config: CollectorConfig,
  token: string | undefined,
): Exclude<LiveTokenResult, { kind: "refused" }> | null {
  if (!token) {
    void refuse(reply, 401, "unauthorized", "missing live token");
    return null;
  }
  const result = readLiveToken(token, config.liveTokenSecret);
  if (result.kind === "refused") {
    void refuse(reply, 401, result.code, "invalid or expired live token");
    return null;
  }
  return result;
}

/** Verify a project token. A session token is refused with `token_scope`. */
export function requireProjectToken(
  reply: FastifyReply,
  config: CollectorConfig,
  token: string | undefined,
): LiveTokenClaims | null {
  const claims = requireAnyToken(reply, config, token);
  if (claims?.kind === "session") {
    refuseTokenScope(reply);
    return null;
  }
  return claims;
}

/** Refuse a valid token on a route, or for a session, it does not cover. */
export function refuseTokenScope(reply: FastifyReply): void {
  void refuse(reply, 403, "token_scope", "this token does not cover this request");
}
