import { createHmac, timingSafeEqual } from "node:crypto";
import { isApiKeyCapability, type ApiKeyCapability } from "@uptimizr/db";

/**
 * Short-lived signed tokens for reading without an API key.
 *
 * **Project tokens** open the live SSE endpoints (ADR 0032 §7). `EventSource` cannot send an `Authorization`/`x-api-key`
 * header, so the dashboard's server exchanges its API key for one of these
 * tokens (`POST /api/v1/live/token`) and the browser passes it as `?token=`.
 * The raw API key never appears in a URL.
 *
 * The token is an HMAC over `{projectId, expiry}` keyed by a server secret, so
 * verification needs no shared state and no lookup. It is intentionally opaque
 * and carries no PII.
 *
 * **Session tokens** read one session and nothing else (ADR 0058 §5), so a
 * backend can hand one to a browser that replays that session. They have their
 * own format and their own signing domain, so a collector that predates them
 * refuses them. Routes refuse them too, unless they opt in with
 * `requireAnyToken` (`auth.ts`).
 */

interface TokenPayload {
  /** Project the token authorizes. */
  p: string;
  /** Expiry in epoch ms. */
  e: number;
  /**
   * Capabilities carried over from the API key that minted the token (#309).
   * `EventSource` cannot send `x-api-key`, so the per-session live-follow
   * endpoint reads the key's `query:raw` grant from here. Absent on tokens
   * minted before capability sets shipped — those resolve to `["query"]`.
   */
  c?: ApiKeyCapability[];
}

/** Format marker of a session token: `s1.<payload>.<signature>`. */
const SESSION_PREFIX = "s1.";

interface SessionTokenPayload {
  /** Project the session belongs to. */
  p: string;
  /** The one session the token reads. */
  s: string;
  /** Expiry in epoch ms. */
  e: number;
}

/** Why a token was not accepted. Matches the `code` the routes answer with. */
export type LiveTokenRefusal = "token_invalid" | "token_expired";

/** Who a token speaks for, or why it was refused. */
export type LiveTokenResult =
  | ({ kind: "project" } & LiveTokenClaims)
  | ({ kind: "session" } & SessionTokenClaims)
  | { kind: "refused"; code: LiveTokenRefusal };

/** What a verified project token authorizes. */
export interface LiveTokenClaims {
  projectId: string;
  capabilities: ApiKeyCapability[];
}

/** What a verified session token authorizes: one session, until `expiresAt`. */
export interface SessionTokenClaims {
  projectId: string;
  sessionId: string;
  expiresAt: number;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

/**
 * HMAC-SHA256 the token payload with the server secret.
 *
 * What is hashed is the **payload**, not a credential: a project id, an expiry
 * and the capability tokens (`{p, e, c}`). The API key that authorized the mint
 * never reaches here — the route reads it from the header, resolves it to a
 * record, and discards it. The `secret` is the server's own high-entropy
 * `LIVE_TOKEN_SECRET`, so HMAC-SHA256 is the right primitive; a slow KDF would
 * only matter if a low-entropy human password were being hashed.
 *
 * (CodeQL's `js/insufficient-password-hash` heuristic flags this because the
 * payload's project id is traced back to a call named `resolveApiKey`. It is a
 * false positive for the reason above — and the same finding is open on `main`.)
 */
function sign(payloadB64: string, secret: string): string {
  return createHmac("sha256", secret).update(payloadB64).digest("base64url");
}

/**
 * Mint a token authorizing `projectId` — with the minting key's `capabilities`
 * — until `now + ttlMs`.
 */
export function mintLiveToken(
  projectId: string,
  capabilities: readonly ApiKeyCapability[],
  secret: string,
  ttlMs: number,
  now: number = Date.now(),
): { token: string; expiresAt: number } {
  const expiresAt = now + ttlMs;
  const payload: TokenPayload = { p: projectId, e: expiresAt, c: [...capabilities] };
  const payloadB64 = b64url(JSON.stringify(payload));
  const token = `${payloadB64}.${sign(payloadB64, secret)}`;
  return { token, expiresAt };
}

/** Mint a token that reads `sessionId` of `projectId`, and nothing else, until `now + ttlMs`. */
export function mintSessionToken(
  projectId: string,
  sessionId: string,
  secret: string,
  ttlMs: number,
  now: number = Date.now(),
): { token: string; expiresAt: number } {
  const expiresAt = now + ttlMs;
  const payload: SessionTokenPayload = { p: projectId, s: sessionId, e: expiresAt };
  const body = SESSION_PREFIX + b64url(JSON.stringify(payload));
  // The prefix is part of what is signed. A project token signs bare base64url,
  // which has no dot, so neither signature can ever stand in for the other.
  return { token: `${body}.${sign(body, secret)}`, expiresAt };
}

/** Check `signature` over `signed` in constant time, then decode `payloadB64`. */
function openPayload(
  signed: string,
  payloadB64: string,
  signature: string,
  secret: string,
): Record<string, unknown> | null {
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(sign(signed, secret));
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const payload: unknown = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    return typeof payload === "object" && payload !== null
      ? (payload as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Verify a token of either kind. The caller must handle `kind: "session"`
 * explicitly, and check the session id.
 */
export function readLiveToken(
  token: string,
  secret: string,
  now: number = Date.now(),
): LiveTokenResult {
  const invalid: LiveTokenResult = { kind: "refused", code: "token_invalid" };
  const expired: LiveTokenResult = { kind: "refused", code: "token_expired" };
  const isSession = token.startsWith(SESSION_PREFIX);
  const start = isSession ? SESSION_PREFIX.length : 0;
  const dot = token.indexOf(".", start);
  if (dot <= start || dot === token.length - 1) return invalid;

  const payload = openPayload(
    token.slice(0, dot),
    token.slice(start, dot),
    token.slice(dot + 1),
    secret,
  );
  if (!payload || typeof payload.p !== "string" || typeof payload.e !== "number") return invalid;

  if (isSession) {
    if (typeof payload.s !== "string" || payload.s.length === 0) return invalid;
    if (now >= payload.e) return expired;
    return {
      kind: "session",
      projectId: payload.p,
      sessionId: payload.s,
      expiresAt: payload.e,
    };
  }
  if (now >= payload.e) return expired;
  // Tokens minted before capability sets shipped carry no `c`; treat them as
  // plain readers so an in-flight token keeps working across an upgrade.
  const capabilities = Array.isArray(payload.c)
    ? payload.c.filter((c): c is ApiKeyCapability => typeof c === "string" && isApiKeyCapability(c))
    : [];
  return {
    kind: "project",
    projectId: payload.p,
    capabilities: capabilities.length > 0 ? capabilities : ["query"],
  };
}
