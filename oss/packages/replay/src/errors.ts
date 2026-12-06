/** Why the collector did not give access to a session. */
export type ReplayAccessReason =
  | "retention_off"
  | "missing_capability"
  | "unauthorized"
  | "token_expired"
  | "token_scope"
  | "network";

export interface ReplayAccessErrorOptions {
  /** What went wrong, without the fix. */
  message?: string;
  /** HTTP status, when the collector answered. */
  status?: number;
  /** The human fix. Defaults to one that fits the reason. */
  hint?: string;
  cause?: unknown;
}

const HINTS: Record<Exclude<ReplayAccessReason, "network">, string> = {
  retention_off: "Set ENABLE_RAW_SESSION_RETENTION=true on the collector and restart it.",
  missing_capability: "Use an API key that holds the query:raw capability.",
  unauthorized:
    "The collector did not accept the credentials. Copy the API key from the same project as " +
    "the session, or check what your backend sends.",
  token_expired: "Return a newly minted token from every getToken() call.",
  token_scope: "The token does not cover this session. Mint it with this session's id.",
};

function networkHint(status: number | undefined): string {
  switch (status) {
    case undefined:
      return (
        "Check the endpoint, that the collector is running, and that its " +
        "COLLECTOR_CORS_ORIGINS includes this page's origin."
      );
    case 404:
      return "Check that the endpoint is the collector's base URL, without /api/v1.";
    case 429:
      return "The collector is rate limiting this client. Wait, or raise COLLECTOR_RATE_LIMIT_MAX.";
    case 503:
      return "The collector is down or has reached LIVE_MAX_CONNECTIONS. Try again later.";
    default:
      return "The collector could not answer the request. Check its logs.";
  }
}

/**
 * A session could not be read. `reason` is for code, `hint` is the fix to show a
 * developer, and `message` contains both. None of them contains a key or token.
 */
export class ReplayAccessError extends Error {
  override readonly name = "ReplayAccessError";
  readonly reason: ReplayAccessReason;
  readonly status?: number;
  readonly hint: string;

  constructor(reason: ReplayAccessReason, options: ReplayAccessErrorOptions = {}) {
    const { status, cause } = options;
    const hint = options.hint ?? (reason === "network" ? networkHint(status) : HINTS[reason]);
    super(
      `${options.message ?? "session access failed"}. ${hint}`,
      cause === undefined ? undefined : { cause },
    );
    this.reason = reason;
    this.status = status;
    this.hint = hint;
  }
}

/** Whether asking again can't help. Network trouble and an expired token may pass. */
export function isFinalRefusal(err: unknown): err is ReplayAccessError {
  return (
    err instanceof ReplayAccessError && err.reason !== "network" && err.reason !== "token_expired"
  );
}

/** The `code` values of the collector's 401 and 403 bodies (ADR 0058 §6). */
const REASON_BY_CODE = new Map<unknown, ReplayAccessReason>([
  ["unauthorized", "unauthorized"],
  ["missing_capability", "missing_capability"],
  ["retention_off", "retention_off"],
  ["token_invalid", "unauthorized"],
  ["token_expired", "token_expired"],
  ["token_scope", "token_scope"],
]);

/** The `error` texts of collectors that send no `code`. Anything else is `unauthorized`. */
const REASON_BY_TEXT = new Map<unknown, ReplayAccessReason>([
  ["raw session retention is disabled", "retention_off"],
  ["api key not permitted to read raw session data", "missing_capability"],
  ["api key not permitted to read", "missing_capability"],
  // Says "invalid or expired", but the source only sends tokens it just fetched,
  // so a new one is worth trying.
  ["invalid or expired live token", "token_expired"],
]);

/** The refusal's JSON body, or an empty one, e.g. for a proxy's own error page. */
async function readRefusal(res: Response): Promise<{ code?: unknown; error?: unknown }> {
  try {
    return ((await res.json()) as { code?: unknown; error?: unknown } | null) ?? {};
  } catch {
    return {};
  }
}

/** Turn a non-2xx collector response into a typed error. `what` names the request. */
export async function accessErrorFrom(what: string, res: Response): Promise<ReplayAccessError> {
  const { status } = res;
  const body = await readRefusal(res);
  const reason =
    status === 401 || status === 403
      ? (REASON_BY_CODE.get(body.code) ?? REASON_BY_TEXT.get(body.error) ?? "unauthorized")
      : "network";
  return new ReplayAccessError(reason, { message: `${what} request failed: ${status}`, status });
}
