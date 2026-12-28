import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { buildLeaderboard, meshLeaderboardPanel } from "../index";
import type { MeshTrendWindow, PanelContext, PanelDataContext, QueryParams } from "../index";

afterEach(cleanup);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Load and render the panel for `meshes` meshes, each clicked once in each of `hours` hours. */
async function loadPanel(meshes: number, hours = 24) {
  const topMeshesBySource = vi.fn(async (params: QueryParams) =>
    Array.from({ length: meshes }, (_, i) => ({
      mesh: `mesh-${i}`,
      source: "mouse",
      count: 1,
    })).slice(0, params.limit),
  );
  const topMeshesTrend = vi.fn(async (params: QueryParams) =>
    Array.from({ length: hours * meshes }, (_, i) => ({
      mesh: `mesh-${i % meshes}`,
      bucket: Math.floor(i / meshes) * HOUR,
      count: 1,
    }))
      .filter((row) => row.bucket >= (params.since ?? 0))
      .slice(0, params.limit),
  );
  const data = await meshLeaderboardPanel.load!({
    api: { topMeshesBySource, topMeshesTrend },
    params: { since: 0, until: hours * HOUR },
    surface: "overview",
  } as unknown as PanelDataContext);
  render(<>{meshLeaderboardPanel.render({ data, ctx: {} as PanelContext })}</>);
  return { data, topMeshesBySource, topMeshesTrend };
}

describe("part-popularity leaderboard", () => {
  it("says so when the source split fills the limit it asked for", async () => {
    const { topMeshesBySource } = await loadPanel(1000);
    expect(topMeshesBySource.mock.calls[0]![0].limit).toBe(1000);
    expect(screen.getByText(/totals and ranks may be off/)).toBeTruthy();
  });

  it("shows no note when the source split is complete", async () => {
    await loadPanel(999);
    expect(screen.getByText("mesh-0")).toBeTruthy();
    expect(screen.queryByText(/totals and ranks may be off/)).toBeNull();
  });

  it("reads on after a full first page of the trend", async () => {
    const { data, topMeshesTrend } = await loadPanel(60);
    expect(topMeshesTrend.mock.calls.length).toBeGreaterThan(1);
    expect(data.trend).toHaveLength(60 * 24);
  });

  it("shows no arrow for steady clicks over an odd number of buckets", async () => {
    await loadPanel(1, 23);
    expect(screen.getByText("mesh-0")).toBeTruthy();
    expect(screen.queryByText(/[▲▼]/)).toBeNull();
  });
});

describe("a single visit", () => {
  // The range is the overview's ("Last 24h"), so its halves only say when the visit was.
  it.each([2, 20])("shows no trend for a visit %d hours ago", async (hoursAgo) => {
    const topMeshesTrend = vi.fn(async () => [
      { mesh: "box", bucket: (24 - hoursAgo) * HOUR, count: 60 },
    ]);
    const ctx = {
      api: {
        topMeshesBySource: async () => [{ mesh: "box", source: "mouse", count: 60 }],
        topMeshesTrend,
      },
      params: { since: 0, until: 24 * HOUR },
      surface: "session",
      sessionId: "s1",
    } as unknown as PanelDataContext;
    const data = await meshLeaderboardPanel.load!(ctx);
    render(<>{meshLeaderboardPanel.render({ data, ctx })}</>);
    expect(screen.getByText("box")).toBeTruthy();
    expect(screen.queryByText(/[▲▼—]/)).toBeNull();
    expect(topMeshesTrend).not.toHaveBeenCalled();
  });
});

describe("the rising/falling arrow", () => {
  const sources = [{ mesh: "box", source: "mouse", count: 60 }];

  /** The arrow's value for clicks at `times`, bucketed the way the collector does it. */
  function delta(times: number[], window: MeshTrendWindow): number {
    const counts = new Map<number, number>();
    for (const t of times.filter((t) => t >= window.since && t < window.until)) {
      const bucket = Math.floor(t / window.intervalMs) * window.intervalMs;
      counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
    }
    const trend = [...counts].map(([bucket, count]) => ({ mesh: "box", bucket, count }));
    return buildLeaderboard(sources, trend, 8, window)[0]!.delta;
  }

  it("is flat for steady clicks, wherever the window cuts its buckets", () => {
    const steady = Array.from({ length: 200 }, (_, i) => i * MINUTE);
    for (const intervalMs of [5 * MINUTE, 15 * MINUTE]) {
      for (let offset = 0; offset < 15; offset++) {
        const since = HOUR + offset * MINUTE;
        const window = { since, until: since + HOUR, intervalMs };
        expect(delta(steady, window), `${intervalMs} ms buckets from ${offset} min`).toBe(0);
      }
    }
  });

  const day = { since: 0, until: 24 * HOUR, intervalMs: HOUR };

  it("falls for a mesh that was active only in the oldest buckets", () => {
    expect(
      delta(
        [0, 1, 1, 2, 2].map((h) => h * HOUR),
        day,
      ),
    ).toBe(-5);
  });

  it("follows the time of a mesh's only bucket, and ignores a cut one", () => {
    const burst = (hour: number) => Array.from({ length: 23 }, (_, i) => hour * HOUR + i);
    expect(delta(burst(2), day)).toBe(-23);
    expect(delta(burst(20), day)).toBe(23);
    expect(delta(burst(24), { ...day, until: 24.5 * HOUR })).toBe(0);
  });

  it("is flat with fewer than two whole buckets", () => {
    const window = { since: HOUR / 2, until: 2.5 * HOUR, intervalMs: HOUR };
    expect(delta([HOUR, HOUR + 1, 2 * HOUR], window)).toBe(0);
  });
});
