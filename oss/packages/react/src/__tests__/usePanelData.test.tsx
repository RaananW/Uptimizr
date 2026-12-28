import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { usePanelData } from "../panels/usePanelData";
import type { PanelContext, PanelDefinition } from "../panels/contract";

afterEach(cleanup);

/** A panel whose loads stay pending until the test settles them. */
function deferredPanel() {
  const calls: Array<{
    ctx: PanelContext & { signal: AbortSignal };
    resolve: (v: string) => void;
  }> = [];
  const panel = {
    id: "p",
    title: "P",
    load: (ctx: PanelContext & { signal: AbortSignal }) =>
      new Promise<string>((resolve) => calls.push({ ctx, resolve })),
    render: () => null,
  } as unknown as PanelDefinition<string>;
  return { panel, calls };
}

const ctxWith = (until: number, extra: Partial<PanelContext> = {}) =>
  ({
    surface: "session",
    sessionId: "s1",
    params: { since: 0, until },
    settings: {},
    ...extra,
  }) as unknown as PanelContext;

describe("usePanelData", () => {
  it("coalesces a refresh that lands while a load is in flight", async () => {
    const { panel, calls } = deferredPanel();
    const { result, rerender } = renderHook(
      ({ ctx, revision }) => usePanelData(panel, ctx, revision),
      { initialProps: { ctx: ctxWith(100), revision: 0 } },
    );
    expect(calls).toHaveLength(1);

    // Two refreshes while the first load runs: neither aborts it nor starts one.
    rerender({ ctx: ctxWith(200), revision: 1 });
    rerender({ ctx: ctxWith(300), revision: 2 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.ctx.signal.aborted).toBe(false);

    // The first result paints, then exactly one follow-up runs on the latest ctx.
    await act(async () => calls[0]!.resolve("first"));
    expect(result.current.data).toBe("first");
    expect(calls).toHaveLength(2);
    expect(calls[1]!.ctx.params).toEqual({ since: 0, until: 300 });

    await act(async () => calls[1]!.resolve("second"));
    await waitFor(() => expect(result.current.data).toBe("second"));
    expect(calls).toHaveLength(2);
  });

  it("coalesces refreshes that move the bounds of a custom window, too", async () => {
    const { panel, calls } = deferredPanel();
    const at = (until: number) =>
      ctxWith(until, { filters: { window: "custom", since: 0, until } });
    const { result, rerender } = renderHook(
      ({ ctx, revision }) => usePanelData(panel, ctx, revision),
      { initialProps: { ctx: at(100), revision: 0 } },
    );
    for (let i = 1; i <= 4; i += 1) rerender({ ctx: at(100 + i), revision: i });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.ctx.signal.aborted).toBe(false);

    await act(async () => calls[0]!.resolve("first"));
    expect(result.current).toMatchObject({ data: "first", outdated: true });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.ctx.params.until).toBe(104);
    // The data belongs to the window its load ran with, not to the first one.
    await act(async () => calls[1]!.resolve("second"));
    expect(result.current).toMatchObject({ data: "second", loading: false, outdated: false });
  });

  it("aborts at once when a brush moves a custom window", async () => {
    const { panel, calls } = deferredPanel();
    const at = (until: number) =>
      ctxWith(until, { filters: { window: "custom", since: 0, until } });
    const { rerender } = renderHook(({ ctx }) => usePanelData(panel, ctx, 0), {
      initialProps: { ctx: at(100) },
    });
    rerender({ ctx: at(50) });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.ctx.signal.aborted).toBe(true);
  });

  it("aborts and reloads at once when the session changes", async () => {
    const { panel, calls } = deferredPanel();
    const { result, rerender } = renderHook(
      ({ ctx, revision }) => usePanelData(panel, ctx, revision),
      { initialProps: { ctx: ctxWith(100), revision: 0 } },
    );
    rerender({ ctx: ctxWith(100, { sessionId: "s2" }), revision: 1 });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.ctx.signal.aborted).toBe(true);

    // The superseded result never paints.
    await act(async () => calls[0]!.resolve("stale"));
    await act(async () => calls[1]!.resolve("fresh"));
    expect(result.current.data).toBe("fresh");
  });

  it("aborts and reloads at once on a filter change without a refresh", () => {
    const { panel, calls } = deferredPanel();
    const { rerender } = renderHook(({ ctx, revision }) => usePanelData(panel, ctx, revision), {
      initialProps: { ctx: ctxWith(100), revision: 0 },
    });
    rerender({ ctx: ctxWith(500), revision: 0 });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.ctx.signal.aborted).toBe(true);
  });

  it("refreshes immediately when nothing is in flight", async () => {
    const { panel, calls } = deferredPanel();
    const { rerender } = renderHook(({ ctx, revision }) => usePanelData(panel, ctx, revision), {
      initialProps: { ctx: ctxWith(100), revision: 0 },
    });
    await act(async () => calls[0]!.resolve("a"));
    rerender({ ctx: ctxWith(200), revision: 1 });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.ctx.params).toEqual({ since: 0, until: 200 });
  });

  describe("outdated", () => {
    const base = {
      baseUrl: "http://c",
      apiKey: "k1",
      filters: { window: "1h", scene: "a" },
    } as unknown as Partial<PanelContext>;
    const start = async () => {
      const { panel, calls } = deferredPanel();
      const view = renderHook(
        (p: { ctx: PanelContext; revision: number; active: boolean }) =>
          usePanelData(panel, p.ctx, p.revision, { active: p.active }),
        { initialProps: { ctx: ctxWith(100, base), revision: 0, active: true } },
      );
      // Nothing on screen yet, so nothing to mark.
      expect(view.result.current.outdated).toBe(false);
      await act(async () => calls[0]!.resolve("a"));
      expect(view.result.current).toMatchObject({ data: "a", outdated: false });
      return { calls, ...view };
    };

    it.each<[string, Partial<PanelContext>]>([
      ["the scene", { filters: { window: "1h", scene: "b" } }],
      ["the time window", { filters: { window: "24h", scene: "a" } }],
      ["a query param", { params: { since: 0, until: 100, source: "touch" } }],
      ["the session", { sessionId: "s2" }],
      ["a setting", { settings: { cellSize: 2 } }],
      ["the project", { apiKey: "k2" }],
      ["the collector", { baseUrl: "http://d" }],
    ])(
      "marks the data when %s changes, out of view too, until the new data is in",
      async (_, change) => {
        const { calls, result, rerender } = await start();
        const ctx = ctxWith(100, { ...base, ...change });
        rerender({ ctx, revision: 0, active: false });
        expect(result.current).toMatchObject({ data: "a", outdated: true });
        expect(calls).toHaveLength(1);

        rerender({ ctx, revision: 0, active: true });
        expect(calls).toHaveLength(2);
        expect(result.current).toMatchObject({ data: "a", outdated: true });
        await act(async () => calls[1]!.resolve("b"));
        expect(result.current).toMatchObject({ data: "b", outdated: false });
      },
    );

    it("leaves a live refresh unmarked, in view and out of it", async () => {
      const { calls, result, rerender } = await start();
      rerender({ ctx: ctxWith(200, base), revision: 1, active: true });
      expect(calls).toHaveLength(2);
      expect(result.current).toMatchObject({ data: "a", loading: true, outdated: false });
      rerender({ ctx: ctxWith(300, base), revision: 2, active: false });
      expect(result.current.outdated).toBe(false);
    });

    it("is not outdated when the viewer goes back to what the data is for", async () => {
      const { result, rerender } = await start();
      const other = ctxWith(100, { ...base, sessionId: "s2" });
      rerender({ ctx: other, revision: 0, active: false });
      rerender({ ctx: ctxWith(100, base), revision: 0, active: false });
      expect(result.current.outdated).toBe(false);
    });
  });

  describe("while inactive (#408)", () => {
    const render = (panel: PanelDefinition<string>, active: boolean) =>
      renderHook(
        (p: { ctx: PanelContext; revision: number; active: boolean }) =>
          usePanelData(panel, p.ctx, p.revision, { active: p.active }),
        { initialProps: { ctx: ctxWith(100), revision: 0, active } },
      );

    it("does not load until it becomes active", async () => {
      const { panel, calls } = deferredPanel();
      const { result, rerender } = render(panel, false);
      rerender({ ctx: ctxWith(200), revision: 1, active: false });
      expect(calls).toHaveLength(0);
      expect(result.current).toEqual({
        data: null,
        loading: true,
        error: null,
        outdated: false,
      });

      rerender({ ctx: ctxWith(200), revision: 1, active: true });
      expect(calls).toHaveLength(1);
      await act(async () => calls[0]!.resolve("a"));
      expect(result.current.data).toBe("a");
    });

    it("skips refreshes, keeps its data, and catches up with one load", async () => {
      const { panel, calls } = deferredPanel();
      const { result, rerender } = render(panel, true);
      await act(async () => calls[0]!.resolve("a"));

      rerender({ ctx: ctxWith(100), revision: 0, active: false });
      rerender({ ctx: ctxWith(200), revision: 1, active: false });
      rerender({ ctx: ctxWith(300), revision: 2, active: false });
      expect(calls).toHaveLength(1);
      expect(result.current.data).toBe("a");

      rerender({ ctx: ctxWith(300), revision: 2, active: true });
      expect(calls).toHaveLength(2);
      expect(calls[1]!.ctx.params).toEqual({ since: 0, until: 300 });
    });

    it("does not load again when nothing changed while it was away", async () => {
      const { panel, calls } = deferredPanel();
      const { rerender } = render(panel, true);
      await act(async () => calls[0]!.resolve("a"));
      rerender({ ctx: ctxWith(100), revision: 0, active: false });
      rerender({ ctx: ctxWith(100), revision: 0, active: true });
      expect(calls).toHaveLength(1);
    });

    it("lets a load finish across a refresh, but aborts it on a filter change", async () => {
      const { panel, calls } = deferredPanel();
      const { result, rerender } = render(panel, true);
      rerender({ ctx: ctxWith(100), revision: 0, active: false });
      rerender({ ctx: ctxWith(200), revision: 1, active: false });
      expect(calls[0]!.ctx.signal.aborted).toBe(false);
      await act(async () => calls[0]!.resolve("a"));
      expect(result.current.data).toBe("a");

      rerender({ ctx: ctxWith(200), revision: 1, active: true });
      expect(calls).toHaveLength(2);
      rerender({ ctx: ctxWith(900), revision: 1, active: false });
      expect(calls[1]!.ctx.signal.aborted).toBe(true);
      expect(calls).toHaveLength(2);

      rerender({ ctx: ctxWith(900), revision: 1, active: true });
      expect(calls).toHaveLength(3);
      expect(calls[2]!.ctx.params).toEqual({ since: 0, until: 900 });
    });

    it("runs a coalesced refresh only once it is active again", async () => {
      const { panel, calls } = deferredPanel();
      const { rerender } = render(panel, true);
      rerender({ ctx: ctxWith(200), revision: 1, active: true }); // coalesced
      rerender({ ctx: ctxWith(200), revision: 1, active: false });
      await act(async () => calls[0]!.resolve("a"));
      expect(calls).toHaveLength(1);
      rerender({ ctx: ctxWith(200), revision: 1, active: true });
      expect(calls).toHaveLength(2);
    });
  });
});
