import { describe, expect, it, vi } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { ReplayAccessError, type ReplayAccessReason } from "../errors.js";
import { fetchSessionEvents, fetchSessionEventsStream } from "../fetchSession.js";

function camera(ts: number): AnyEvent {
  return {
    type: "camera_sample",
    projectId: "p",
    sessionId: "s",
    ts,
    sdkVersion: "0.1.0",
    position: [0, 0, 0],
    direction: [0, 0, 1],
  } as AnyEvent;
}

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
  } as unknown as Response;
}

function ndjsonResponse(lines: string[], ok = true, status = 200): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return {
    ok,
    status,
    headers: new Headers({ "content-type": "application/x-ndjson; charset=utf-8" }),
    body,
  } as unknown as Response;
}

function arrayResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
  } as unknown as Response;
}

async function collect(iter: AsyncIterable<AnyEvent>): Promise<AnyEvent[]> {
  const out: AnyEvent[] = [];
  for await (const e of iter) out.push(e);
  return out;
}

describe("fetchSessionEvents", () => {
  it("requests the replay endpoint with the api key and returns sorted events", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse([camera(200), camera(100)]));
    const events = await fetchSessionEvents({
      endpoint: "https://collect.example.com",
      apiKey: "k",
      sessionId: "abc/def",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://collect.example.com/api/v1/sessions/abc%2Fdef/events",
      { headers: { "x-api-key": "k" } },
    );
    expect(events.map((e) => e.ts)).toEqual([100, 200]);
  });

  it("throws on a non-ok response", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(null, false, 403));
    await expect(
      fetchSessionEvents({
        endpoint: "https://c",
        apiKey: "k",
        sessionId: "s",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/403/);
  });

  it("throws on an invalid payload", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse([{ nope: true }]));
    await expect(
      fetchSessionEvents({
        endpoint: "https://c",
        apiKey: "k",
        sessionId: "s",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/invalid session payload/);
  });
});

describe("fetchSessionEventsStream", () => {
  it("negotiates NDJSON and yields each validated line", async () => {
    const fetchImpl = vi.fn(async () =>
      ndjsonResponse([`${JSON.stringify(camera(100))}\n`, `${JSON.stringify(camera(200))}\n`]),
    );
    const events = await collect(
      fetchSessionEventsStream({
        endpoint: "https://collect.example.com",
        apiKey: "k",
        sessionId: "abc/def",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    );

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://collect.example.com/api/v1/sessions/abc%2Fdef/events?format=ndjson",
      { headers: { "x-api-key": "k", accept: "application/x-ndjson" } },
    );
    expect(events.map((e) => e.ts)).toEqual([100, 200]);
  });

  it("handles lines split across chunks and a final line without a trailing newline", async () => {
    const line1 = JSON.stringify(camera(100));
    const line2 = JSON.stringify(camera(200));
    // Split mid-line and omit the last newline.
    const fetchImpl = vi.fn(async () =>
      ndjsonResponse([line1.slice(0, 5), `${line1.slice(5)}\n${line2}`]),
    );
    const events = await collect(
      fetchSessionEventsStream({
        endpoint: "https://c",
        apiKey: "k",
        sessionId: "s",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    );
    expect(events.map((e) => e.ts)).toEqual([100, 200]);
  });

  it("skips and counts malformed / invalid lines without failing", async () => {
    const onMalformedLine = vi.fn();
    const fetchImpl = vi.fn(async () =>
      ndjsonResponse([
        `${JSON.stringify(camera(100))}\n`,
        `not json\n`,
        `${JSON.stringify({ nope: true })}\n`,
        `${JSON.stringify(camera(200))}\n`,
      ]),
    );
    const events = await collect(
      fetchSessionEventsStream({
        endpoint: "https://c",
        apiKey: "k",
        sessionId: "s",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        onMalformedLine,
      }),
    );
    expect(events.map((e) => e.ts)).toEqual([100, 200]);
    expect(onMalformedLine).toHaveBeenCalledTimes(2);
    expect(onMalformedLine).toHaveBeenLastCalledWith(2);
  });

  it("falls back to a JSON array when the server ignores NDJSON negotiation", async () => {
    const fetchImpl = vi.fn(async () => arrayResponse([camera(200), camera(100)]));
    const events = await collect(
      fetchSessionEventsStream({
        endpoint: "https://c",
        apiKey: "k",
        sessionId: "s",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    );
    // Array fallback is sorted by ts like fetchSessionEvents.
    expect(events.map((e) => e.ts)).toEqual([100, 200]);
  });

  it("throws on a non-ok response", async () => {
    const fetchImpl = vi.fn(async () => ndjsonResponse([], false, 403));
    await expect(
      collect(
        fetchSessionEventsStream({
          endpoint: "https://c",
          apiKey: "k",
          sessionId: "s",
          fetchImpl: fetchImpl as unknown as typeof fetch,
        }),
      ),
    ).rejects.toThrow(/403/);
  });
});

describe("access errors", () => {
  const SECRET = "utk_secret";

  /** Run both readers against `fetchImpl` and return what each threw. */
  async function failures(fetchImpl: () => Promise<Response>): Promise<ReplayAccessError[]> {
    const options = {
      endpoint: "https://c",
      apiKey: SECRET,
      sessionId: "s",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    };
    const thrown = await Promise.all([
      fetchSessionEvents(options).catch((err: unknown) => err),
      collect(fetchSessionEventsStream(options)).catch((err: unknown) => err),
    ]);
    for (const err of thrown) {
      expect(err).toBeInstanceOf(ReplayAccessError);
      expect(err).toBeInstanceOf(Error);
      expect(String(err) + String((err as Error).cause)).not.toContain(SECRET);
    }
    return thrown as ReplayAccessError[];
  }

  const retentionText = { error: "raw session retention is disabled" };
  const rawText = { error: "api key not permitted to read raw session data" };
  const refusals: [string, number, unknown, ReplayAccessReason][] = [
    ["code unauthorized", 401, { code: "unauthorized", error: "x" }, "unauthorized"],
    ["code token_invalid", 401, { code: "token_invalid", error: "x" }, "unauthorized"],
    ["code token_expired", 401, { code: "token_expired", error: "x" }, "token_expired"],
    ["code token_scope", 403, { code: "token_scope", error: "x" }, "token_scope"],
    ["code missing_capability", 403, { code: "missing_capability" }, "missing_capability"],
    ["code retention_off", 403, { code: "retention_off" }, "retention_off"],
    ["an unknown code by its text", 403, { code: "new", ...retentionText }, "retention_off"],
    ["missing key text", 401, { error: "missing api key" }, "unauthorized"],
    ["invalid key text", 401, { error: "invalid api key" }, "unauthorized"],
    ["retention text", 403, retentionText, "retention_off"],
    ["raw capability text", 403, rawText, "missing_capability"],
    [
      "query capability text",
      403,
      { error: "api key not permitted to read" },
      "missing_capability",
    ],
    ["a null body", 403, null, "unauthorized"],
    ["a server error", 500, { code: "unauthorized" }, "network"],
    ["a rate limit", 429, { error: "Too Many Requests" }, "network"],
  ];
  it.each(refusals)("maps %s", async (_name, status, body, reason) => {
    const errors = await failures(async () => Response.json(body, { status }));
    for (const err of errors) {
      expect(err).toMatchObject({ name: "ReplayAccessError", reason, status });
      expect(err.hint.length).toBeGreaterThan(0);
      expect(err.message).toContain(String(status));
      expect(err.message).toContain(err.hint);
    }
  });

  it("maps a refusal without a JSON body", async () => {
    const errors = await failures(async () => new Response("<h1>No</h1>", { status: 401 }));
    for (const err of errors) expect(err.reason).toBe("unauthorized");
  });

  it("reports an unreachable collector without the runtime's message", async () => {
    const errors = await failures(async () => {
      throw new TypeError(`Headers.append: "${SECRET}" is an invalid header value.`);
    });
    for (const err of errors) {
      expect(err.reason).toBe("network");
      expect(err.status).toBeUndefined();
    }
  });

  it.each(["application/x-ndjson", "application/json"])(
    "reports a %s download that breaks off",
    async (type) => {
      const errors = await failures(async () => {
        let sent = false;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent) controller.error(new TypeError("terminated"));
            else controller.enqueue(new TextEncoder().encode(`${JSON.stringify(camera(100))}\n`));
            sent = true;
          },
        });
        return new Response(body, { headers: { "content-type": type } });
      });
      for (const err of errors) expect(err.reason).toBe("network");
    },
  );

  it("stops the download when the reader leaves the loop", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start: (c) => c.enqueue(new TextEncoder().encode(`${JSON.stringify(camera(100))}\n`)),
      cancel,
    });
    const fetchImpl = async (): Promise<Response> =>
      new Response(body, { headers: { "content-type": "application/x-ndjson" } });
    for await (const event of fetchSessionEventsStream({
      endpoint: "https://c",
      apiKey: "k",
      sessionId: "s",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })) {
      expect(event.ts).toBe(100);
      break;
    }
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("accepts an endpoint with a path or a trailing slash", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse([]));
    for (const endpoint of ["https://c/analytics", "https://c/analytics/"]) {
      await fetchSessionEvents({
        endpoint,
        apiKey: "k",
        sessionId: "s",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });
      expect(fetchImpl).toHaveBeenLastCalledWith(
        "https://c/analytics/api/v1/sessions/s/events",
        expect.anything(),
      );
    }
  });
});
