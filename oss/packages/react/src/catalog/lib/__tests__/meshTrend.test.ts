import { describe, expect, it, vi } from "vitest";
import type { CollectorApi, MeshTrendPoint, QueryParams } from "../../../api";
import { loadMeshTrend, TREND_PAGE_ROWS } from "../meshTrend";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * A collector holding hourly rows: filters by `since`, groups by `interval`,
 * oldest bucket first, cut at `limit`.
 */
function collector(all: MeshTrendPoint[]) {
  const topMeshesTrend = vi.fn(async (params: QueryParams = {}) => {
    const width = (params.interval ?? 3600) * 1000;
    const groups = new Map<string, MeshTrendPoint>();
    for (const row of all) {
      if (row.bucket < (params.since ?? 0)) continue;
      const grouped = { ...row, bucket: Math.floor(row.bucket / width) * width };
      const group = groups.get(key(grouped));
      if (group) group.count += row.count;
      else groups.set(key(grouped), grouped);
    }
    return [...groups.values()].sort((a, b) => a.bucket - b.bucket).slice(0, params.limit);
  });
  return { api: { topMeshesTrend } as unknown as CollectorApi, topMeshesTrend };
}

/** Every one of `meshes` meshes active in every one of `buckets` hourly buckets. */
function grid(meshes: number, buckets: number): MeshTrendPoint[] {
  return Array.from({ length: buckets }, (_, b) =>
    Array.from({ length: meshes }, (_, m) => ({ mesh: `m${m}`, bucket: b * HOUR, count: 1 })),
  ).flat();
}

const key = (row: MeshTrendPoint) => `${row.mesh}@${row.bucket}`;

describe("loadMeshTrend", () => {
  it("reads a small trend in one request", async () => {
    const rows = grid(3, 24);
    const { api, topMeshesTrend } = collector(rows);
    const { signal } = new AbortController();
    expect(await loadMeshTrend(api, { since: 0, until: DAY }, signal)).toEqual({
      points: rows,
      window: { since: 0, until: DAY, intervalMs: HOUR },
    });
    expect(topMeshesTrend).toHaveBeenCalledTimes(1);
    expect(topMeshesTrend).toHaveBeenCalledWith(
      { since: 0, until: DAY, interval: 3600, limit: TREND_PAGE_ROWS },
      { signal },
    );
  });

  it("passes the signal to every read of an all-time trend", async () => {
    const { api, topMeshesTrend } = collector(grid(150, 24));
    const { signal } = new AbortController();
    await loadMeshTrend(api, {}, signal);
    expect(topMeshesTrend.mock.calls.length).toBeGreaterThan(1);
    for (const call of topMeshesTrend.mock.calls) {
      expect((call as unknown[])[1]).toEqual({ signal });
    }
  });

  it("reads on when a scene has more (mesh, bucket) rows than one page", async () => {
    // 150 meshes x 24 buckets = 3600 rows; one page ends inside the 7th bucket.
    const rows = grid(150, 24);
    const { api, topMeshesTrend } = collector(rows);
    const { points: trend } = await loadMeshTrend(api, { since: 0, until: DAY });
    expect(trend).toHaveLength(rows.length);
    expect(new Set(trend.map(key))).toEqual(new Set(rows.map(key)));
    expect(topMeshesTrend.mock.calls.length).toBeGreaterThan(1);
  });

  it("sizes the buckets of an all-time range by the oldest interaction", async () => {
    const now = Date.now();
    const { api, topMeshesTrend } = collector([{ mesh: "box", bucket: now - 48 * DAY, count: 1 }]);
    const { window } = await loadMeshTrend(api, { scene: "lobby" });
    expect(topMeshesTrend.mock.calls[0]![0]).toEqual({ scene: "lobby", interval: 3600, limit: 1 });
    // 48 days / 24 buckets = 2 days, rounded up to the next friendly step.
    expect(topMeshesTrend.mock.calls[1]![0]).toMatchObject({ interval: 604_800 });
    // Activity began inside the oldest hour, so that hour isn't compared.
    const oldestHour = Math.floor((now - 48 * DAY) / HOUR) * HOUR;
    expect(window).toMatchObject({ since: oldestHour + HOUR, intervalMs: 7 * DAY });
  });

  it("returns nothing for an all-time range with no interactions", async () => {
    const { api, topMeshesTrend } = collector([]);
    expect(await loadMeshTrend(api, {})).toEqual({ points: [] });
    expect(topMeshesTrend).toHaveBeenCalledTimes(1);
  });

  it("uses wider buckets when the scene has too many meshes for the fine ones", async () => {
    // At 900 meshes a page holds one whole bucket: 24 hourly ones don't fit, 8 of 3 h do.
    const { api, topMeshesTrend } = collector(grid(900, 24));
    const { points: trend } = await loadMeshTrend(api, { since: 0, until: DAY });
    expect(trend).toHaveLength(900 * 8);
    expect(trend.reduce((sum, row) => sum + row.count, 0)).toBe(900 * 24);
    // One request is enough to see that the hourly buckets won't fit.
    const hourly = topMeshesTrend.mock.calls.filter(([params]) => params?.interval === 3600);
    expect(hourly).toHaveLength(1);
  });

  it("returns no trend, rather than a cut one, when it can't read all of it", async () => {
    const { api } = collector(grid(TREND_PAGE_ROWS + 1, 24));
    expect(await loadMeshTrend(api, { since: 0, until: DAY })).toEqual({ points: [] });
  });

  it("returns no trend when the pages run out, and reads equal widths only once", async () => {
    // 105 days is 15 one-week buckets at either resolution, and a page holds one of them.
    const weekly = Array.from({ length: 15 }, (_, week) =>
      grid(900, 1).map((row) => ({ ...row, bucket: week * 7 * DAY })),
    ).flat();
    const { api, topMeshesTrend } = collector(weekly);
    expect(await loadMeshTrend(api, { since: 0, until: 105 * DAY })).toEqual({ points: [] });
    expect(topMeshesTrend).toHaveBeenCalledTimes(10);
  });

  it("ends the window now when the range ends in the future", async () => {
    const { api } = collector([]);
    const before = Date.now();
    const { window } = await loadMeshTrend(api, { since: before - DAY, until: before + DAY });
    expect(window!.until).toBeGreaterThanOrEqual(before);
    expect(window!.until).toBeLessThanOrEqual(Date.now());
  });

  it("stops reading once the load is aborted", async () => {
    const { api, topMeshesTrend } = collector(grid(150, 24));
    const controller = new AbortController();
    topMeshesTrend.mockImplementationOnce(async () => {
      controller.abort();
      return grid(150, 24).slice(0, TREND_PAGE_ROWS);
    });
    await loadMeshTrend(api, { since: 0, until: DAY }, controller.signal);
    expect(topMeshesTrend).toHaveBeenCalledTimes(1);
  });
});
