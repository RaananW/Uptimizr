import { describe, expect, it, vi } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { ReplayPlayer } from "../player.js";

/** One event every 100 ms, from 0 to 1000. */
const events = Array.from(
  { length: 11 },
  (_, i) => ({ type: "custom", ts: 5_000 + i * 100, name: String(i) }) as unknown as AnyEvent,
);

/** A player whose callback for the event at `at` runs `act`, once unless it says otherwise. */
function setup(at: number, act: (player: ReplayPlayer) => void, { times = 1 } = {}) {
  let clock = 0;
  let frame: (() => void) | undefined;
  let applied: number[] = [];
  let left = times;
  let calls = 0;
  const player = new ReplayPlayer(
    events,
    {
      reset: () => (applied = []),
      apply(event) {
        applied.push(event.ts - 5_000);
        if (++calls > 100) throw new Error("the player never stops");
        if (event.ts - 5_000 === at && left-- > 0) act(player);
      },
    },
    {},
    {
      now: () => clock,
      requestFrame: (cb) => {
        frame = cb;
        return 1;
      },
      cancelFrame: () => (frame = undefined),
    },
  );
  return {
    player,
    applied: () => applied,
    /** One frame after `ms`, as after a moment in a hidden tab. */
    frame(ms: number) {
      clock += ms;
      const run = frame;
      frame = undefined;
      run?.();
    },
  };
}

describe("controls used from a driver callback", () => {
  it.each(["frame", "seek"] as const)("stop() during a %s ends at the start", (by) => {
    const { player, applied, frame } = setup(300, (p) => p.stop(), { times: Infinity });
    const progress = vi.fn();
    player.on("progress", progress);
    player.play();
    if (by === "frame") frame(800);
    else player.seek(800);
    expect(applied()).toEqual([]);
    expect(player).toMatchObject({ elapsedMs: 0, isPlaying: false });
    expect(progress).not.toHaveBeenCalled(); // the step it interrupted made none
  });

  it.each(["frame", "seek"] as const)("a seek back during a %s ends where it says", (by) => {
    const { player, applied, frame } = setup(600, (p) => p.seek(200), { times: Infinity });
    player.play();
    if (by === "frame") frame(800);
    else player.seek(800);
    expect(applied()).toEqual([0, 100, 200]);
    expect(player).toMatchObject({ elapsedMs: 200, isPlaying: true });
    frame(100);
    expect(applied()).toEqual([0, 100, 200, 300]);
  });

  it("a seek during a seek forgets what the first one had applied beyond it", () => {
    const { player, applied } = setup(600, (p) => p.seek(400));
    player.seek(800);
    expect(applied()).toEqual([0, 100, 200, 300, 400]);
    expect(player.elapsedMs).toBe(400);
  });

  it("a seek ahead applies every event once", () => {
    const { player, applied } = setup(300, (p) => p.seek(1000));
    const complete = vi.fn();
    player.on("complete", complete);
    player.seek(500);
    expect(applied()).toEqual(events.map((e) => e.ts - 5_000));
    expect(complete).toHaveBeenCalledOnce();
  });

  it("pause() stops playback at the event, and play() goes on from there", () => {
    const { player, applied, frame } = setup(300, (p) => p.pause());
    player.play();
    frame(800);
    expect(applied()).toEqual([0, 100, 200, 300]);
    expect(player).toMatchObject({ elapsedMs: 300, isPlaying: false });
    player.play();
    frame(100);
    expect(applied()).toEqual([0, 100, 200, 300, 400]);
  });

  it("pause() during a seek stops the clock, but the seek gets where it was going", () => {
    const { player, applied } = setup(300, (p) => p.pause());
    player.play();
    player.seek(800);
    expect(applied()).toHaveLength(9);
    expect(player).toMatchObject({ elapsedMs: 800, isPlaying: false });
  });
});
