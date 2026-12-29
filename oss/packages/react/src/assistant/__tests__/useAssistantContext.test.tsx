/**
 * Project-context injection in `useAssistant` (ADR 0051 §5, design sketch §E.1).
 *
 * The hook reads `GET /api/v1/context` when the collector connection is
 * established and folds a compact rendering of it into the system prompt, so the
 * model sees this project's real scene ids, region ids and custom-event names
 * before it picks tool arguments. Two outcomes have to hold:
 *
 * - **with** a context: the names are in the system message, on every send,
 *   read again each time so they include what was recorded since the last turn;
 * - **without** one — a collector too old to serve the endpoint, or a failing
 *   read — the assistant works exactly as it did before, with no error surfaced
 *   to the user.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, cleanup, waitFor } from "@testing-library/react";
import type { LlmProvider, ProviderResponse } from "@uptimizr/agent-core";
import { CollectorApi } from "../../api";
import { useAssistant } from "../useAssistant";

vi.mock("@uptimizr/agent-core/providers/webllm", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  createWebLlmProvider: () => nextProvider,
  clearCachedModels: async (): Promise<string[]> => [],
}));
vi.mock("@uptimizr/agent-core/providers/hosted", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  createHostedProvider: () => nextProvider,
}));

let nextProvider: LlmProvider;

const HOSTED = {
  backend: "hosted" as const,
  hosted: { api: "openai" as const, endpoint: "https://api.example/v1", apiKey: "k", model: "m" },
};

/** A context document as the collector serves it (the fields the rendering uses). */
const CONTEXT = {
  project: { id: "p1", store: "duckdb", collectorVersion: "2.0.0" },
  dataQuality: {
    lastEventAt: Date.now() - 60_000,
    sessions24h: 12,
    retention: { rawSessions: false },
  },
  scenes: [
    {
      id: "main-hall",
      label: "Main Hall",
      proxy: true,
      regions: [{ id: "counter", label: "Till" }],
    },
  ],
  vocabulary: {
    customEvents: [{ name: "add_to_cart", count28d: 311, props: { sku: "string" } }],
    meshes: { count: 3, top: ["buy_button"] },
    inputActions: [],
  },
  metrics: { disabledByCapture: ["mesh_dwell"] },
};

/**
 * A collector whose `read` answers the context endpoint from `context` (or
 * rejects with `error`) and everything else with `[]`.
 */
function fakeApi(options: { context?: unknown; error?: Error } = {}) {
  const read = vi.fn(async (path: string): Promise<unknown> => {
    if (path === "api/v1/context") {
      if (options.error) throw options.error;
      return options.context ?? null;
    }
    return [];
  });
  return { read } as unknown as CollectorApi & { read: typeof read };
}

/** Capture the system message of every provider turn. */
function capturingProvider(): { provider: LlmProvider; systems: string[] } {
  const systems: string[] = [];
  return {
    systems,
    provider: {
      complete: vi.fn(async (req: { messages: { role: string; content: string }[] }) => {
        const system = req.messages.find((m) => m.role === "system");
        systems.push(system?.content ?? "");
        return { kind: "final", content: "ok" } as ProviderResponse;
      }),
    },
  };
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("useAssistant — project context", () => {
  it("fetches the context once the collector connection exists", async () => {
    const api = fakeApi({ context: CONTEXT });
    const { result } = renderHook(() => useAssistant({ api, backend: HOSTED }));

    await waitFor(() => expect(result.current.projectContext).not.toBeNull());
    expect(api.read).toHaveBeenCalledWith("api/v1/context");
    expect(result.current.projectContext).toMatchObject({ project: { id: "p1" } });
  });

  it("injects the project's real scene, region and custom-event names into the system prompt", async () => {
    const { provider, systems } = capturingProvider();
    nextProvider = provider;
    const api = fakeApi({ context: CONTEXT });
    const { result } = renderHook(() => useAssistant({ api, backend: HOSTED }));
    await waitFor(() => expect(result.current.projectContext).not.toBeNull());

    await act(async () => {
      await result.current.send("what sells best?");
    });

    const system = systems[0]!;
    expect(system).toContain("main-hall");
    expect(system).toContain("counter");
    expect(system).toContain("add_to_cart");
    expect(system).toContain("sku: string");
    expect(system).toContain("mesh_dwell");
    expect(system).toContain("Raw session access is OFF");
    // The original prompt is still there, ahead of the context block.
    expect(system).toContain("epoch milliseconds:");
    expect(system.indexOf("Current time:")).toBeLessThan(system.indexOf("main-hall"));
  });

  it("keeps the context on every later send, in the single system message", async () => {
    const { provider, systems } = capturingProvider();
    nextProvider = provider;
    const api = fakeApi({ context: CONTEXT });
    const { result } = renderHook(() => useAssistant({ api, backend: HOSTED }));
    await waitFor(() => expect(result.current.projectContext).not.toBeNull());

    await act(async () => {
      await result.current.send("first");
    });
    await act(async () => {
      await result.current.send("second");
    });

    expect(systems).toHaveLength(2);
    for (const system of systems) expect(system).toContain("add_to_cart");
    expect(result.current.messages.filter((m) => m.role === "system")).toHaveLength(1);
  });

  it("degrades silently when the collector has no context endpoint (404)", async () => {
    const { provider, systems } = capturingProvider();
    nextProvider = provider;
    const api = fakeApi({ error: Object.assign(new Error("Not Found"), { status: 404 }) });
    const { result } = renderHook(() => useAssistant({ api, backend: HOSTED }));

    await waitFor(() => expect(api.read).toHaveBeenCalledWith("api/v1/context"));

    await act(async () => {
      await result.current.send("what sells best?");
    });

    expect(result.current.projectContext).toBeNull();
    // No error surfaced, and the prompt is the unchanged one.
    expect(result.current.error).toBeNull();
    expect(result.current.status).toBe("idle");
    expect(systems[0]).toContain("epoch milliseconds:");
    expect(systems[0]).not.toContain("Project context");
  });

  /** A second document, as the collector serves it once another scene has events. */
  const LATER = { ...CONTEXT, scenes: [...CONTEXT.scenes, { id: "arena", label: null }] };

  it("reads the context again on every send, so new scenes reach the model", async () => {
    const { provider, systems } = capturingProvider();
    nextProvider = provider;
    const api = fakeApi({ context: CONTEXT });
    const { result } = renderHook(() => useAssistant({ api, backend: HOSTED }));
    await waitFor(() => expect(result.current.projectContext).not.toBeNull());

    await act(() => result.current.send("first"));
    api.read.mockImplementation(async (path) => (path === "api/v1/context" ? LATER : []));
    await act(() => result.current.send("second"));

    expect(systems[0]).not.toContain("arena");
    expect(systems[1]).toContain("arena");
    expect(result.current.projectContext).toEqual(LATER);
  });

  it("keeps the previous context when a later read fails", async () => {
    const { provider, systems } = capturingProvider();
    nextProvider = provider;
    const api = fakeApi({ context: CONTEXT });
    const { result } = renderHook(() => useAssistant({ api, backend: HOSTED }));
    await waitFor(() => expect(result.current.projectContext).not.toBeNull());

    api.read.mockRejectedValue(new Error("offline"));
    await act(() => result.current.send("what sells best?"));

    expect(systems[0]).toContain("main-hall");
    expect(result.current.projectContext).toEqual(CONTEXT);
    expect(result.current.error).toBeNull();
  });

  it("doesn't hold a turn for a slow read, and uses its result on the next one", async () => {
    const { provider, systems } = capturingProvider();
    nextProvider = provider;
    const api = fakeApi({ context: CONTEXT });
    const { result } = renderHook(() => useAssistant({ api, backend: HOSTED }));
    await waitFor(() => expect(result.current.projectContext).not.toBeNull());

    const answers: ((document: unknown) => void)[] = [];
    api.read.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const before = performance.now();
    await act(() => result.current.send("first"));
    expect(performance.now() - before).toBeLessThan(1500);
    expect(systems[0]).toContain("main-hall");
    expect(systems[0]).not.toContain("arena");

    await act(async () => answers[0]!(LATER));
    await act(() => result.current.send("second"));
    expect(systems[1]).toContain("arena");

    // The second turn's read answers after a third one started and finished.
    api.read.mockImplementation(async () => LATER);
    await act(() => result.current.send("third"));
    await act(async () => answers[1]!(CONTEXT));
    expect(result.current.projectContext).toEqual(LATER);
  });

  it("waits longer for the first document, which a turn has no substitute for", async () => {
    const { provider, systems } = capturingProvider();
    nextProvider = provider;
    const api = fakeApi();
    api.read.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(CONTEXT), 800)),
    );
    const { result } = renderHook(() => useAssistant({ api, backend: HOSTED }));
    await act(() => result.current.send("what sells best?"));
    expect(systems[0]).toContain("main-hall");
  });

  it("sends nothing to the provider when the conversation is reset during the read", async () => {
    const { provider, systems } = capturingProvider();
    nextProvider = provider;
    const api = fakeApi({ context: CONTEXT });
    const { result } = renderHook(() => useAssistant({ api, backend: HOSTED }));
    await waitFor(() => expect(result.current.projectContext).not.toBeNull());

    api.read.mockImplementation(() => new Promise(() => {}));
    await act(async () => {
      const turn = result.current.send("never mind");
      result.current.reset();
      await turn;
    });
    expect(systems).toEqual([]);
    expect(result.current.messages).toEqual([]);
    expect(result.current.status).toBe("idle");
    expect(result.current.error).toBeNull();
  });

  it("drops the context when a new connection can't serve one", async () => {
    const { result, rerender } = renderHook(({ api }) => useAssistant({ api, backend: HOSTED }), {
      initialProps: { api: fakeApi({ context: CONTEXT }) },
    });
    await waitFor(() => expect(result.current.projectContext).not.toBeNull());
    rerender({ api: fakeApi({ error: new Error("Not Found") }) });
    await waitFor(() => expect(result.current.projectContext).toBeNull());
  });

  describe("how long a turn waits for the read", () => {
    /** An api whose context reads answer after `delay()` ms, or never. */
    const slowApi = (delay: () => number, document: () => unknown = () => CONTEXT) => {
      const api = fakeApi();
      api.read.mockImplementation(
        () =>
          new Promise((resolve) => {
            if (delay() !== Infinity) setTimeout(() => resolve(document()), delay());
          }),
      );
      return api;
    };
    const start = async (api: CollectorApi) => {
      const { provider, systems } = capturingProvider();
      nextProvider = provider;
      // Load the lazy provider chunk with real timers: imports don't run on fake ones.
      await import("@uptimizr/agent-core/providers/hosted");
      vi.useFakeTimers();
      const { result } = renderHook(() => useAssistant({ api, backend: HOSTED }));
      const send = (text: string) => act(async () => void result.current.send(text));
      const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      return { result, systems, send, pass };
    };

    it("takes a read that answers in 100 ms into the same turn", async () => {
      let document: unknown = CONTEXT;
      const { result, systems, send, pass } = await start(
        slowApi(
          () => 100,
          () => document,
        ),
      );
      await pass(100);
      expect(result.current.projectContext).toEqual(CONTEXT);
      document = LATER;
      await send("first");
      await pass(100);
      expect(systems).toHaveLength(1);
      expect(systems[0]).toContain("arena");
    });

    it("gives up on a first read that never answers after 2 s, and waits 500 ms after that", async () => {
      let delay = Infinity;
      const { result, systems, send, pass } = await start(slowApi(() => delay));
      await send("first");
      await pass(1_900);
      expect(systems).toHaveLength(0);
      await pass(200);
      expect(systems).toHaveLength(1);
      expect(systems[0]).not.toContain("Project context");
      expect(result.current.status).toBe("idle");

      await send("second");
      await pass(400);
      expect(systems).toHaveLength(1);
      await pass(200);
      expect(systems).toHaveLength(2);

      // The collector recovers.
      delay = 100;
      await send("third");
      await pass(100);
      expect(systems[2]).toContain("main-hall");
    });

    it("uses what the read on connecting brought when the turn's own read hangs", async () => {
      const delays = [100, Infinity];
      const { systems, send, pass } = await start(slowApi(() => delays[0]!));
      delays.shift();
      await send("first");
      await pass(2_000);
      expect(systems[0]).toContain("main-hall");
    });

    it("ends the wait at once on Stop", async () => {
      const { result, systems, send, pass } = await start(slowApi(() => Infinity));
      await send("never mind");
      expect(result.current.isBusy).toBe(true);
      await act(async () => result.current.cancel());
      expect(result.current.status).toBe("idle");
      await pass(5_000);
      expect(systems).toEqual([]);
      expect(result.current.error).toBeNull();
    });

    it("doesn't count a stopped wait as a slow collector", async () => {
      const { result, systems, send, pass } = await start(slowApi(() => Infinity));
      await send("never mind");
      await act(async () => result.current.cancel());
      await send("again");
      await pass(1_900);
      expect(systems).toHaveLength(0);
    });

    it("leaves the next turn's status alone when a reset turn ends", async () => {
      const { result, send, pass } = await start(slowApi(() => Infinity));
      await send("old");
      // Both in one go, so the old turn ends while the new one is running.
      await act(async () => {
        result.current.reset();
        void result.current.send("new");
      });
      expect(result.current.isBusy).toBe(true);
      await pass(1_000);
      expect(result.current.isBusy).toBe(true);
      await pass(1_100);
      expect(result.current.status).toBe("idle");
      expect(result.current.messages.at(-1)).toMatchObject({ role: "assistant", content: "ok" });
    });
  });

  describe("when the connection changes", () => {
    beforeEach(() => {
      vi.spyOn(CollectorApi.prototype, "whoami").mockRejectedValue(new Error("no network"));
    });

    /** A real client whose reads the test answers. */
    const client = (project: string) => {
      const api = new CollectorApi("http://c", `key-${project}`, "assistant");
      const answers: ((document: unknown) => void)[] = [];
      vi.spyOn(api, "read").mockImplementation(() => new Promise((r) => answers.push(r)));
      return { api, answers };
    };
    const documentOf = (project: string) => ({
      ...CONTEXT,
      scenes: [{ id: `scene-of-${project}`, label: null }],
    });
    const hook = (api: CollectorApi) =>
      renderHook((p: { api: CollectorApi }) => useAssistant({ api: p.api, backend: HOSTED }), {
        initialProps: { api },
      });

    it("doesn't store a late read of the previous project", async () => {
      const [a, b] = [client("a"), client("b")];
      const { result, rerender } = hook(a.api);
      rerender({ api: b.api });
      await act(async () => a.answers[0]!(documentOf("a")));
      expect(result.current.projectContext).toBeNull();
      await act(async () => b.answers[0]!(documentOf("b")));
      expect(result.current.projectContext).toEqual(documentOf("b"));
    });

    it("doesn't store it either for a host's own client, which has no known project", async () => {
      let answer = (_: unknown) => {};
      const a = fakeApi();
      a.read.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
      const b = fakeApi();
      b.read.mockImplementation(() => new Promise(() => {}));
      const { result, rerender } = hook(a);
      rerender({ api: b });
      await act(async () => answer(documentOf("a")));
      expect(result.current.projectContext).toBeNull();
    });

    it("gives a turn that has no document none of the next project's", async () => {
      const { provider, systems } = capturingProvider();
      nextProvider = provider;
      const [a, b] = [client("a"), client("b")];
      const { result, rerender } = hook(a.api);
      let turn = Promise.resolve();
      await act(async () => void (turn = result.current.send("what sells best?")));
      rerender({ api: b.api });
      await act(async () => b.answers[0]!(documentOf("b")));
      await act(async () => {
        a.answers.forEach((answer) => answer(null));
        await turn;
      });
      expect(systems[0]).not.toContain("Project context");
    });

    it("doesn't use the previous project's document while the new one's is read", async () => {
      const { provider, systems } = capturingProvider();
      nextProvider = provider;
      const [a, b] = [client("a"), client("b")];
      const { result, rerender } = hook(a.api);
      await act(async () => a.answers[0]!(documentOf("a")));
      expect(result.current.projectContext).toEqual(documentOf("a"));

      rerender({ api: b.api });
      expect(result.current.projectContext).toBeNull();
      await act(async () => {
        const turn = result.current.send("what sells best?");
        b.answers.forEach((answer) => answer(null));
        await turn;
      });
      expect(systems[0]).not.toContain("scene-of-a");
    });

    it("tells projects apart by URL when a proxy adds the API key", async () => {
      const read = vi.fn(() => new Promise<unknown>(() => {}));
      read.mockResolvedValueOnce(documentOf("a"));
      vi.spyOn(CollectorApi.prototype, "read").mockImplementation(read);
      const { result, rerender } = hook(new CollectorApi("http://proxy/a", "", "assistant"));
      await waitFor(() => expect(result.current.projectContext).toEqual(documentOf("a")));
      rerender({ api: new CollectorApi("http://proxy/b", "", "assistant") });
      expect(result.current.projectContext).toBeNull();
    });

    it("does the same for a host that passes collectorUrl and apiKey", async () => {
      const read = vi
        .spyOn(CollectorApi.prototype, "read")
        .mockImplementationOnce(async () => documentOf("a"))
        .mockImplementation(() => new Promise(() => {}));
      const { result, rerender } = renderHook(
        (p: { apiKey: string }) =>
          useAssistant({ collectorUrl: "http://c", apiKey: p.apiKey, backend: HOSTED }),
        { initialProps: { apiKey: "a" } },
      );
      await waitFor(() => expect(result.current.projectContext).toEqual(documentOf("a")));
      rerender({ apiKey: "b" });
      expect(result.current.projectContext).toBeNull();
      expect(read).toHaveBeenCalledTimes(2);
    });

    it.each(["its own read answers", "its own read fails"])(
      "keeps a waiting turn on the project it was asked in, when %s",
      async (outcome) => {
        const { provider, systems } = capturingProvider();
        nextProvider = provider;
        const [a, b] = [client("a"), client("b")];
        const { result, rerender } = hook(a.api);
        await act(async () => a.answers[0]!(documentOf("a")));

        let turn = Promise.resolve();
        await act(async () => void (turn = result.current.send("what sells best?")));
        rerender({ api: b.api });
        await act(async () => b.answers[0]!(documentOf("b")));
        await act(async () => {
          a.answers[1]!(outcome.endsWith("answers") ? documentOf("a") : null);
          await turn;
        });
        expect(systems[0]).toContain("scene-of-a");
        expect(systems[0]).not.toContain("scene-of-b");
        expect(result.current.projectContext).toEqual(documentOf("b"));
      },
    );

    it("treats a client built again on every render as the same connection", async () => {
      const { provider, systems } = capturingProvider();
      nextProvider = provider;
      let document: unknown = CONTEXT;
      vi.spyOn(CollectorApi.prototype, "read").mockImplementation(async () => document);
      const { result } = renderHook(() =>
        useAssistant({ api: new CollectorApi("http://c", "k"), backend: HOSTED }),
      );
      await waitFor(() => expect(result.current.projectContext).toEqual(CONTEXT));
      document = LATER;
      await act(() => result.current.send("what sells best?"));
      expect(systems[0]).toContain("arena");
      expect(result.current.status).toBe("idle");
      expect(result.current.messages.at(-1)).toMatchObject({ role: "assistant", content: "ok" });
      expect(result.current.projectContext).toEqual(LATER);
    });
  });

  it("leaves the context null with no collector connection", () => {
    const { result } = renderHook(() => useAssistant({ backend: HOSTED }));
    expect(result.current.projectContext).toBeNull();
  });
});
