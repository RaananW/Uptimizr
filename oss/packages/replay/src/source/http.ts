import * as z from "zod";
import { accessErrorFrom, ReplayAccessError } from "../errors.js";
import type { CollectorAuth, CollectorSourceOptions } from "./types.js";

/** Join the collector's base URL, which may have a path or a trailing slash, with an API path. */
export function apiUrl(endpoint: string, path: string): string {
  let end = endpoint.length;
  while (endpoint[end - 1] === "/") end -= 1;
  return `${endpoint.slice(0, end)}/api/v1/${path}`;
}

export function sessionEventsPath(sessionId: string): string {
  return `sessions/${encodeURIComponent(sessionId)}/events`;
}

/**
 * `fetch` that reports every failure as a {@link ReplayAccessError}. The original
 * error is left out on purpose: some runtimes quote the URL or a header value in
 * it, and those can hold a token or key.
 */
export async function send(
  fetchImpl: typeof fetch,
  what: string,
  url: string,
  init: RequestInit,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch {
    throw new ReplayAccessError("network", { message: `${what} request failed` });
  }
  if (!res.ok) throw await accessErrorFrom(what, res);
  return res;
}

const liveTokenSchema = z.object({ token: z.string().min(1) });

interface Credentials {
  headers: Record<string, string>;
  /** Project-wide live token for `?token=`. Only the `apiKey` mode uses one. */
  queryToken?: string;
}

/** Requests one session's data, with the credentials the host configured. */
export interface CollectorClient {
  events(signal?: AbortSignal): Promise<Response>;
  tail(signal?: AbortSignal): Promise<Response>;
  presence(signal?: AbortSignal): Promise<Response>;
}

export function createCollectorClient(options: CollectorSourceOptions): CollectorClient {
  const { endpoint, sessionId } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const auth: CollectorAuth = options;

  /** Run a host callback. Its failure is retried like a network failure. */
  async function ask<T>(name: string, callback: () => Promise<T>): Promise<T> {
    try {
      return await callback();
    } catch (cause) {
      // Lets a host end the retries, e.g. because the viewer signed out.
      if (cause instanceof ReplayAccessError) throw cause;
      throw new ReplayAccessError("network", {
        message: `${name}() failed`,
        hint: "Check your own endpoint behind it. The original error is in `cause`.",
        cause,
      });
    }
  }

  async function credentials(
    live: boolean,
    accept: string,
    signal?: AbortSignal,
  ): Promise<Credentials> {
    if ("getToken" in auth && auth.getToken) {
      const token: unknown = await ask("getToken", () => auth.getToken());
      if (typeof token !== "string" || token === "") {
        throw new ReplayAccessError("unauthorized", {
          message: "getToken() returned no token",
          hint: "It must resolve to the token string.",
        });
      }
      return { headers: { authorization: `Bearer ${token}`, accept } };
    }
    if ("getHeaders" in auth && auth.getHeaders) {
      return { headers: await ask("getHeaders", () => auth.getHeaders()) };
    }
    const headers = { "x-api-key": (auth as { apiKey: string }).apiKey };
    if (!live) return { headers: { ...headers, accept } };

    // The live routes don't take an API key, so exchange it for a live token. This
    // works on every collector that has live routes.
    const what = "live token";
    const res = await send(fetchImpl, what, apiUrl(endpoint, "live/token"), {
      method: "POST",
      headers,
      cache: "no-store",
      signal,
    });
    const parsed = liveTokenSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) {
      throw new ReplayAccessError("network", { message: `${what} response was not understood` });
    }
    return { headers: { accept }, queryToken: parsed.data.token };
  }

  /** One request, sent a second time with fresh credentials if they had expired. */
  async function request(
    what: string,
    path: string,
    live: boolean,
    accept: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const { headers, queryToken } = await credentials(live, accept, signal);
      signal?.throwIfAborted();
      const url = apiUrl(endpoint, path);
      try {
        return await send(
          fetchImpl,
          what,
          queryToken ? `${url}?token=${encodeURIComponent(queryToken)}` : url,
          { headers, cache: "no-store", signal },
        );
      } catch (err) {
        const expired = err instanceof ReplayAccessError && err.reason === "token_expired";
        if (!expired || attempt > 0 || signal?.aborted) throw err;
      }
    }
  }

  const sse = "text/event-stream";
  return {
    events: (signal) =>
      request(
        "session events",
        // `format` rather than `Accept`, which getHeaders() may not set.
        `${sessionEventsPath(sessionId)}?format=ndjson`,
        false,
        "application/x-ndjson",
        signal,
      ),
    tail: (signal) =>
      request("live session", `live/sessions/${encodeURIComponent(sessionId)}`, true, sse, signal),
    presence: (signal) => request("live presence", "live/presence", true, sse, signal),
  };
}
