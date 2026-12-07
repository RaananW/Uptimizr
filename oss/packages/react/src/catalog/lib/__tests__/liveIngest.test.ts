import { ReplayPlayer } from "@uptimizr/replay";
import type { AnyEvent } from "@uptimizr/schema";
import { describe, expect, it } from "vitest";
import { countSeparatePulses, createLiveRayScheduler } from "../liveIngest";

interface LiveEventLike {
  type: string;
  ts: number;
  [key: string]: unknown;
}

/**
 * The live replay's bookkeeping, run over whole event streams shaped like the
 * ones a connector sends: a click is four events in one millisecond (press,
 * release, click, pick), camera samples stream between them, events arrive in
 * SDK batches seconds after they happened, and the stream's connect-time
 * backfill repeats the tail the replay already loaded.
 */

/** The four events one click on `mesh` emits, all with the same `ts`. */
function click(ts: number, mesh = "wall-s"): LiveEventLike[] {
  return [
    { type: "pointer_down", ts, hitMesh: mesh },
    { type: "pointer_up", ts, hitMesh: mesh },
    { type: "pointer_click", ts, hitMesh: mesh, hitPoint: [0, 1, 2] },
    { type: "mesh_interaction", ts, mesh, point: [0, 1, 2] },
  ];
}

/** Camera samples every `step` ms over `[from, to)`. */
function cameras(from: number, to: number, step = 100): LiveEventLike[] {
  const out: LiveEventLike[] = [];
  for (let ts = from; ts < to; ts += step) {
    out.push({ type: "camera_sample", ts, position: [0, 1.8, 0], direction: [0, 0, 1] });
  }
  return out;
}

const byTs = (a: LiveEventLike, b: LiveEventLike): number => a.ts - b.ts;

/**
 * Feed `batches` through a player and scheduler the way the replay does. Each
 * batch arrives with the playhead at `arriveAt` (session-relative ms).
 */
function replay(
  loaded: LiveEventLike[],
  batches: { arriveAt: number; events: LiveEventLike[] }[],
  baseTs = 0,
) {
  const player = new ReplayPlayer(
    loaded as unknown as AnyEvent[],
    { reset() {}, apply() {} },
    { live: true, liveDelayMs: 0 },
  );
  let playhead = 0;
  const scheduler = createLiveRayScheduler(() => playhead);
  const accepted: LiveEventLike[] = [];
  const clicks: { at: number; shownAt: number }[] = [];
  const picks: { at: number; shownAt: number }[] = [];
  player.on("append", (events) => {
    for (const ev of events as unknown as LiveEventLike[]) {
      accepted.push(ev);
      const at = ev.ts - baseTs;
      if (ev.type === "pointer_click") clicks.push({ at, shownAt: scheduler.click(at) });
      if (ev.type === "mesh_interaction") picks.push({ at, shownAt: scheduler.pick(at) });
    }
  });
  for (const batch of batches) {
    playhead = batch.arriveAt;
    for (const ev of batch.events) player.append([ev as unknown as AnyEvent]);
  }
  return { accepted, clicks, picks };
}

describe("createLiveRayScheduler", () => {
  it("plays a click that arrives late from the moment it arrives", () => {
    let now = 4_000;
    const scheduler = createLiveRayScheduler(() => now);
    expect(scheduler.click(1_000)).toBe(4_000);
    // A click from the future of the playhead plays at its own time.
    now = 4_100;
    expect(createLiveRayScheduler(() => now).click(5_000)).toBe(5_000);
  });

  it("does not let the schedule fall behind the live edge after a pause", () => {
    let now = 4_000;
    const scheduler = createLiveRayScheduler(() => now);
    scheduler.click(1_000);
    now = 20_000; // the next batch arrives much later
    expect(scheduler.click(16_000)).toBe(20_000);
  });

  it("plays a click that is older than the previous one at the playhead", () => {
    let now = 4_000;
    const scheduler = createLiveRayScheduler(() => now);
    scheduler.click(2_000);
    now = 4_200;
    expect(scheduler.click(1_500)).toBe(4_200);
  });
});

describe("clicks a lost connection missed", () => {
  it("leaves minutes-old ones at their own time, and plays the recent ones", () => {
    const scheduler = createLiveRayScheduler(() => 300_000);
    expect([100_000, 160_000, 269_999].map((at) => scheduler.click(at))).toEqual([
      100_000, 160_000, 269_999,
    ]);
    expect(scheduler.pick(269_999)).toBe(269_999);
    // Recent clicks don't queue up behind them.
    expect(scheduler.click(298_000)).toBe(300_000);
    expect(scheduler.pick(298_000)).toBe(300_000);
    expect(scheduler.click(299_000)).toBe(301_000);
  });
});

describe("a live session, end to end", () => {
  it("draws every click of a batch, each in turn at its real spacing", () => {
    // Three locked clicks 900 ms apart, all sent in one SDK batch that reaches
    // the dashboard 3 s after the first one.
    const events = [
      ...cameras(10_000, 13_500),
      ...click(11_000),
      ...click(11_900),
      ...click(12_800),
    ].sort(byTs);
    const { clicks, picks } = replay(cameras(0, 10_000), [{ arriveAt: 14_000, events }]);

    expect(clicks.map((c) => c.at)).toEqual([11_000, 11_900, 12_800]);
    expect(clicks.map((c) => c.shownAt)).toEqual([14_000, 14_900, 15_800]);
    // Each pick plays with its own click, not as an extra pulse.
    expect(picks.map((p) => p.shownAt)).toEqual([14_000, 14_900, 15_800]);
  });

  it("keeps every click across batches, the backfill overlap and same-ms neighbours", () => {
    // Loaded history ends with a click at 10 000; the stream starts with a
    // backfill from 9 000, then two batches 3 s apart.
    const loaded = [...cameras(0, 10_100), ...click(10_000)].sort(byTs);
    const backfill = [...cameras(9_000, 10_100), ...click(10_000)].sort(byTs);
    const batch1 = [...cameras(10_100, 13_000), ...click(11_000), ...click(11_000, "door")].sort(
      byTs,
    );
    const batch2 = [...cameras(13_000, 16_000), ...click(14_500)].sort(byTs);
    const { accepted, clicks } = replay(loaded, [
      { arriveAt: 10_100, events: backfill },
      { arriveAt: 13_200, events: batch1 },
      { arriveAt: 16_200, events: batch2 },
    ]);

    // The loaded click is not drawn twice; the two clicks in the same
    // millisecond on different meshes are both kept.
    expect(clicks.map((c) => c.at)).toEqual([11_000, 11_000, 14_500]);
    // No event is accepted twice, and every new camera sample is.
    expect(new Set(accepted.map((e) => [e.type, e.ts, e.hitMesh, e.mesh].join())).size).toBe(
      accepted.length,
    );
    expect(accepted.filter((e) => e.type === "camera_sample")).toHaveLength(29 + 30);
    // Nothing older than the loaded history is accepted.
    expect(accepted.every((e) => e.ts > 10_000)).toBe(true);
  });
});

describe("countSeparatePulses", () => {
  it("counts rays that start together as one pulse", () => {
    // Three clicks drawn in the same few frames, as when a batch played at once.
    expect(countSeparatePulses([14_000, 14_016, 14_033], 450)).toBe(1);
  });

  it("counts rays at their real spacing as separate pulses", () => {
    expect(countSeparatePulses([15_800, 14_000, 14_900], 450)).toBe(3);
    expect(countSeparatePulses([], 450)).toBe(0);
  });
});
