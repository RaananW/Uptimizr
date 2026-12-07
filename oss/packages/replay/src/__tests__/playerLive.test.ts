import { describe, expect, it, vi } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { ReplayPlayer } from "../player.js";
import type { PlayerEnv, ReplayDriver, ReplayOptions } from "../types.js";

const BASE = 1_000_000;

/** An event at `at` ms after time zero. */
function event(at: number, fields: Record<string, unknown> = {}): AnyEvent {
  return {
    type: "camera_sample",
    projectId: "p",
    sessionId: "s",
    ts: BASE + at,
    sdkVersion: "0.1.0",
    position: [at, 0, 0],
    direction: [0, 0, 1],
    ...fields,
  } as unknown as AnyEvent;
}

const sessionEnd = (at: number) => event(at, { type: "session_end" });

/** One event per second from `from` to `to`, inclusive. */
function seconds(from: number, to: number): AnyEvent[] {
  const events: AnyEvent[] = [];
  for (let at = from; at <= to; at += 1000) events.push(event(at));
  return events;
}

const times = (events: readonly AnyEvent[]) => events.map((e) => e.ts - BASE);

function setup(events: readonly AnyEvent[], options: ReplayOptions = {}) {
  let clock = 5_000;
  let nextId = 1;
  const frames = new Map<number, () => void>();
  const env: PlayerEnv = {
    now: () => clock,
    requestFrame: (cb) => {
      frames.set(nextId, cb);
      return nextId++;
    },
    cancelFrame: (id) => frames.delete(id),
  };
  const applied: AnyEvent[] = [];
  const driver = {
    reset: vi.fn(() => {
      applied.length = 0;
    }),
    apply: vi.fn((e: AnyEvent) => {
      applied.push(e);
    }),
  } satisfies ReplayDriver;
  const player = new ReplayPlayer(events, driver, options, env);
  const modes: string[] = [];
  const complete = vi.fn();
  player.on("mode", (mode) => modes.push(mode));
  player.on("complete", complete);
  return {
    player,
    driver,
    modes,
    complete,
    frames,
    applied: () => times(applied),
    /** Let time pass without a frame, as in a hidden tab. */
    wait(ms: number) {
      clock += ms;
    },
    /** Let time pass, then draw one frame. */
    frame(ms = 0) {
      clock += ms;
      const pending = [...frames.values()];
      frames.clear();
      for (const cb of pending) cb();
    },
  };
}

describe("what a timeline needs", () => {
  it("has the events in time order, and a time zero that later events don't move", () => {
    const t = setup([], { live: true });
    expect([t.player.events, t.player.startTs]).toEqual([[], 0]);
    t.player.append([event(2_000), event(1_000)]);
    t.player.append([event(1_500), event(0)]);
    expect(times(t.player.events)).toEqual([0, 1_000, 1_500, 2_000]);
    expect(t.player.startTs).toBe(BASE + 1_000);
  });

  it("reports each start and stop once, whoever caused it", () => {
    const t = setup(seconds(0, 2_000));
    const log: string[] = [];
    t.player.on("playing", (isPlaying) => {
      expect(t.player.isPlaying).toBe(isPlaying);
      log.push(isPlaying ? "play" : "stop");
    });
    t.player.on("complete", () => log.push("complete"));
    t.player.play();
    t.player.play();
    t.player.pause();
    t.player.pause();
    t.player.play();
    t.frame(5_000);
    expect(log).toEqual(["play", "stop", "play", "stop", "complete"]);
  });

  it("stays paused when a listener pauses what goLive() started", () => {
    const t = setup(seconds(0, 20_000), { live: true });
    t.player.pause();
    t.player.on("playing", (isPlaying) => isPlaying && t.player.pause());
    t.player.goLive();
    expect(t.player).toMatchObject({ isPlaying: false, mode: "review" });
  });
});

describe("follow mode", () => {
  it("starts liveDelayMs behind the newest event and advances with the wall clock", () => {
    const t = setup(seconds(0, 20_000), { live: true });
    expect(t.player.mode).toBe("follow");
    expect(t.player.canFollow).toBe(true);
    expect(t.player.elapsedMs).toBe(14_000);
    expect(t.player.isPlaying).toBe(false);

    t.player.play();
    t.frame();
    expect(t.player.elapsedMs).toBe(14_000);
    expect(t.applied().at(-1)).toBe(14_000);

    t.frame(2_500);
    expect(t.player.elapsedMs).toBe(16_500);
    expect(t.applied().at(-1)).toBe(16_000);
    expect(t.driver.reset).not.toHaveBeenCalled();
  });

  it("starts at time zero when the session is shorter than the delay", () => {
    const t = setup(seconds(0, 4_000), { live: true });
    expect(t.player.elapsedMs).toBe(0);
  });

  it("stays near the edge when events are appended before play()", () => {
    const t = setup([], { live: true });
    t.player.append(seconds(0, 4_000));
    t.player.append(seconds(5_000, 15_000));
    expect(t.player.elapsedMs).toBe(9_000);
  });

  it("plays smoothly across batches", () => {
    const t = setup(seconds(0, 10_000), { live: true });
    t.player.play();
    for (let batch = 1; batch <= 5; batch++) {
      for (let i = 0; i < 50; i++) t.frame(100);
      expect(t.player.elapsedMs).toBe(4_000 + batch * 5_000);
      t.player.append(seconds(6_000 + batch * 5_000, 10_000 + batch * 5_000));
    }
    expect(t.driver.reset).not.toHaveBeenCalled();
  });

  it("waits at the newest event, then plays on from there", () => {
    const t = setup(seconds(0, 10_000), { live: true });
    t.player.play();
    t.frame(8_000);
    expect(t.player.elapsedMs).toBe(10_000);
    t.frame(3_000);
    expect(t.player.elapsedMs).toBe(10_000);
    expect(t.player.durationMs).toBe(10_000);
    expect(t.player.isPlaying).toBe(true);
    expect(t.complete).not.toHaveBeenCalled();

    t.player.append(seconds(11_000, 15_000));
    t.frame(1_000);
    expect(t.player.elapsedMs).toBe(11_000);
  });

  it("does not count the wait for a batch as playback when no frame was drawn", () => {
    const t = setup(seconds(0, 10_000), { live: true });
    t.player.play();
    t.frame(6_000);
    t.wait(5_000);
    t.player.append(seconds(11_000, 15_000));
    t.frame(1_000);
    expect(t.player.elapsedMs).toBe(11_000);
  });

  it("jumps to liveDelayMs behind once it is more than twice the delay behind", () => {
    const t = setup(seconds(0, 10_000), { live: true });
    t.player.play();
    t.frame(6_000);
    expect(t.player.elapsedMs).toBe(10_000);

    // Exactly twice the delay: no jump.
    t.player.append([event(22_000)]);
    t.frame();
    expect(t.player.elapsedMs).toBe(10_000);

    t.player.append([event(22_001)]);
    t.frame();
    expect(t.player.elapsedMs).toBe(16_001);
    expect(t.driver.reset).not.toHaveBeenCalled();
  });

  it("uses the liveDelayMs option", () => {
    const t = setup(seconds(0, 10_000), { live: true, liveDelayMs: 1_000 });
    expect(t.player.elapsedMs).toBe(9_000);
    t.player.play();
    t.frame();
    t.player.append([event(12_000)]);
    t.frame();
    expect(t.player.elapsedMs).toBe(11_000);
  });

  it("always runs at speed 1 and keeps the chosen speed for review", () => {
    const t = setup(seconds(0, 20_000), { live: true, speed: 4 });
    expect(t.player.speed).toBe(1);
    t.player.play();
    t.frame(1_000);
    expect(t.player.elapsedMs).toBe(15_000);

    t.player.setSpeed(2);
    expect(t.player.speed).toBe(1);
    t.frame(1_000);
    expect(t.player.elapsedMs).toBe(16_000);

    t.player.seek(0);
    expect(t.player.speed).toBe(2);
    t.frame(1_000);
    expect(t.player.elapsedMs).toBe(2_000);
  });
});

describe("liveDelayMs: 0", () => {
  const live0 = { live: true, liveDelayMs: 0 };

  it("runs at the edge and grows the duration with the wall clock", () => {
    const t = setup(seconds(0, 10_000), live0);
    expect(t.player.elapsedMs).toBe(10_000);
    t.player.play();
    t.frame(700);
    expect(t.player.elapsedMs).toBe(10_700);
    expect(t.player.durationMs).toBe(10_700);
    t.frame(300);
    expect(t.player.durationMs).toBe(11_000);
  });

  it("moves to an event that is ahead of the playhead", () => {
    const t = setup(seconds(0, 10_000), live0);
    t.player.play();
    t.frame(1_000);
    t.player.append([event(14_000)]);
    t.frame();
    expect(t.player.elapsedMs).toBe(14_000);
    expect(t.player.durationMs).toBe(14_000);
  });

  it("applies events the clock has already passed, as long as they are in order", () => {
    const t = setup(seconds(0, 10_000), live0);
    t.player.play();
    t.frame(5_500);
    t.player.append(seconds(11_000, 15_000));
    t.frame(100);
    expect(t.player.elapsedMs).toBe(15_600);
    expect(t.applied()).toEqual(times(seconds(0, 15_000)));
  });

  it("stops growing in review and returns to the edge with goLive()", () => {
    const t = setup(seconds(0, 10_000), live0);
    t.player.play();
    t.frame(1_000);
    t.player.seek(2_000);
    t.frame(500);
    expect(t.player.elapsedMs).toBe(2_500);
    expect(t.player.durationMs).toBe(11_000);
    t.player.goLive();
    expect(t.player.elapsedMs).toBe(11_000);
    t.frame(250);
    expect(t.player.durationMs).toBe(11_250);
  });

  it("ends on the recorded duration, not the one the clock grew", () => {
    const t = setup(seconds(0, 10_000), live0);
    const progress = vi.fn();
    t.player.on("progress", progress);
    t.player.play();
    t.frame(5_000);
    t.player.append([sessionEnd(12_000)]);
    t.frame(100);
    expect(t.player.durationMs).toBe(12_000);
    expect(t.player.elapsedMs).toBe(12_000);
    expect(progress).toHaveBeenLastCalledWith(12_000, 12_000);
    expect(t.complete).toHaveBeenCalledTimes(1);
  });
});

describe("leaving and re-entering follow", () => {
  it("pause() switches to review and goLive() plays again near the edge", () => {
    const t = setup(seconds(0, 20_000), { live: true });
    t.player.play();
    t.frame(1_000);
    t.player.pause();
    expect(t.player.mode).toBe("review");
    expect(t.player.isPlaying).toBe(false);

    t.player.append(seconds(21_000, 30_000));
    expect(t.player.elapsedMs).toBe(15_000);
    t.wait(60_000);
    t.player.goLive();
    expect(t.player.mode).toBe("follow");
    expect(t.player.isPlaying).toBe(true);
    expect(t.player.elapsedMs).toBe(24_000);
    expect(t.applied().at(-1)).toBe(24_000);
    t.frame(1_000);
    expect(t.player.elapsedMs).toBe(25_000);
    expect(t.modes).toEqual(["review", "follow"]);
    expect(t.driver.reset).not.toHaveBeenCalled();
  });

  it("play() after a pause continues in review, from where it stopped", () => {
    const t = setup(seconds(0, 20_000), { live: true });
    t.player.play();
    t.frame();
    t.player.pause();
    t.wait(10_000);
    t.player.play();
    t.frame(1_000);
    expect(t.player.mode).toBe("review");
    expect(t.player.elapsedMs).toBe(15_000);
  });

  it("seek() switches to review and keeps playing from the new position", () => {
    const t = setup(seconds(0, 20_000), { live: true });
    t.player.play();
    t.frame();
    t.wait(50);
    t.player.seek(3_000);
    expect(t.modes).toEqual(["review"]);
    expect(t.player.elapsedMs).toBe(3_000);
    t.frame(1_000);
    expect(t.player.elapsedMs).toBe(4_000);
  });

  it("goLive() does not move a playhead that is already closer to the edge back", () => {
    const t = setup(seconds(0, 20_000), { live: true });
    t.player.seek(18_000);
    t.player.goLive();
    expect(t.player.elapsedMs).toBe(18_000);
    expect(t.applied()).toEqual(times(seconds(0, 18_000)));
  });

  it("goLive() while playing starts the follow clock from now", () => {
    const t = setup(seconds(0, 20_000), { live: true });
    t.player.seek(0);
    t.player.play();
    t.wait(500);
    t.player.goLive();
    t.frame();
    expect(t.player.elapsedMs).toBe(14_000);
  });

  it("goLive() does nothing on a recorded session", () => {
    const t = setup(seconds(0, 5_000));
    expect(t.player.mode).toBe("review");
    expect(t.player.canFollow).toBe(false);
    t.player.goLive();
    expect(t.player.mode).toBe("review");
    expect(t.player.isPlaying).toBe(false);
  });

  it("stop() rewinds and leaves follow", () => {
    const t = setup(seconds(0, 20_000), { live: true });
    t.player.play();
    t.frame();
    t.player.stop();
    expect(t.player.mode).toBe("review");
    expect(t.player.elapsedMs).toBe(0);
    expect(t.applied()).toEqual([]);
    expect(t.player.canFollow).toBe(true);
  });
});

describe("review of a session that can still grow", () => {
  it("waits at the end and continues when events arrive", () => {
    const t = setup(seconds(0, 10_000), { live: true });
    t.player.seek(9_000);
    t.player.play();
    t.frame(5_000);
    expect(t.player.elapsedMs).toBe(10_000);
    expect(t.player.isPlaying).toBe(true);
    expect(t.complete).not.toHaveBeenCalled();

    t.player.append(seconds(11_000, 40_000));
    t.frame(1_000);
    expect(t.player.mode).toBe("review");
    expect(t.player.elapsedMs).toBe(11_000); // no jump in review
  });

  it("clamps a seek past the end", () => {
    const t = setup(seconds(0, 10_000), { live: true });
    t.player.seek(99_000);
    expect(t.player.elapsedMs).toBe(10_000);
    expect(t.complete).not.toHaveBeenCalled();
    t.player.append(seconds(11_000, 12_000));
    expect(t.applied().at(-1)).toBe(10_000);
  });
});

describe("the end of a live session", () => {
  it("turns into a recorded session and completes once, after session_end has played", () => {
    const onComplete = vi.fn();
    const t = setup(seconds(0, 10_000), { live: true, onComplete });
    t.player.play();
    t.frame();
    t.player.append([sessionEnd(11_000)]);
    t.frame(6_000);
    expect(t.player.canFollow).toBe(true);
    expect(t.complete).not.toHaveBeenCalled();

    t.frame(1_000);
    expect(t.player.canFollow).toBe(false);
    expect(t.modes).toEqual(["review"]);
    expect(t.player.isPlaying).toBe(false);
    expect(t.complete).toHaveBeenCalledTimes(1);

    t.frame(1_000);
    t.player.goLive();
    t.player.append([sessionEnd(11_000)]);
    t.player.update(11_000);
    expect(t.player.mode).toBe("review");
    expect(t.complete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("plays the events the SDK records just after session_end before completing", () => {
    const t = setup(seconds(0, 10_000), { live: true });
    t.player.play();
    t.frame();
    t.player.append([sessionEnd(10_500), event(10_510, { type: "hover_dwell", mesh: "box" })]);
    t.frame(6_500);
    expect(t.player.canFollow).toBe(false);
    expect(t.complete).not.toHaveBeenCalled();
    t.frame(10);
    expect(t.applied().at(-1)).toBe(10_510);
    expect(t.complete).toHaveBeenCalledTimes(1);
  });

  it("ends in review too", () => {
    const t = setup([...seconds(0, 10_000), sessionEnd(10_500)], { live: true });
    t.player.seek(10_500);
    expect(t.player.canFollow).toBe(false);
    expect(t.complete).toHaveBeenCalledTimes(1);
  });

  it("ends when session_end arrives behind the playhead", () => {
    const t = setup(seconds(0, 10_000), { live: true });
    t.player.play();
    t.frame(6_000);
    t.player.append([sessionEnd(9_500)]);
    t.frame();
    expect(t.player.canFollow).toBe(false);
    expect(t.complete).toHaveBeenCalledTimes(1);
    expect(t.applied()).not.toContain(9_500);
  });

  it("can be replayed from the start", () => {
    const t = setup([...seconds(0, 2_000), sessionEnd(2_500)], { live: true });
    t.player.seek(2_500);
    t.player.play();
    expect(t.driver.reset).toHaveBeenCalledTimes(1);
    t.frame(2_500);
    expect(t.player.isPlaying).toBe(false);
    expect(t.applied()).toEqual([0, 1_000, 2_000, 2_500]);
  });

  it("plays what it holds after end(), then completes once without a session_end", () => {
    const t = setup(seconds(0, 10_000), { live: true });
    t.player.play();
    t.frame();
    t.player.end();
    expect(t.player.canFollow).toBe(true);
    t.frame(5_999);
    expect(t.complete).not.toHaveBeenCalled();

    t.frame(1);
    expect(t.applied().at(-1)).toBe(10_000);
    expect(t.player.canFollow).toBe(false);
    expect(t.modes).toEqual(["review"]);
    t.player.end();
    t.frame(1_000);
    expect(t.complete).toHaveBeenCalledTimes(1);
  });

  it("completes at once when end() finds nothing left to play", () => {
    const waiting = setup(seconds(0, 10_000), { live: true });
    waiting.player.seek(10_000);
    expect(waiting.complete).not.toHaveBeenCalled();
    waiting.player.end();
    expect(waiting.player.canFollow).toBe(false);
    expect(waiting.complete).toHaveBeenCalledTimes(1);

    const atEdge = setup(seconds(0, 10_000), { live: true, liveDelayMs: 0 });
    atEdge.player.play();
    atEdge.frame(3_000);
    atEdge.player.end();
    expect(atEdge.player.durationMs).toBe(10_000);
    expect(atEdge.player.elapsedMs).toBe(10_000);
    expect(atEdge.complete).toHaveBeenCalledTimes(1);

    const empty = setup([], { live: true });
    empty.player.play();
    empty.player.end();
    expect(empty.player.isPlaying).toBe(false);
    expect(empty.player.canFollow).toBe(false);
    expect(empty.complete).toHaveBeenCalledTimes(1);
  });

  it("ignores end() on a recorded session", () => {
    const t = setup(seconds(0, 2_000));
    t.player.end();
    expect(t.complete).not.toHaveBeenCalled();
    t.player.play();
    t.frame(2_000);
    expect(t.complete).toHaveBeenCalledTimes(1);
  });
});

describe("append", () => {
  it("drops repeats and reports only the new events", () => {
    const t = setup(seconds(0, 5_000), { live: true });
    const appended = vi.fn();
    t.player.on("append", appended);

    t.player.append(seconds(3_000, 5_000));
    expect(appended).not.toHaveBeenCalled();

    t.player.append([...seconds(3_000, 7_000), event(7_000)]);
    expect(appended).toHaveBeenCalledTimes(1);
    expect(times(appended.mock.calls[0]![0] as AnyEvent[])).toEqual([6_000, 7_000]);

    t.player.seek(7_000);
    expect(t.applied()).toEqual(times(seconds(0, 7_000)));
  });

  it("keeps different events of the same millisecond, in arrival order", () => {
    const key = (code: string) =>
      event(1_000, { type: "input_action", action: "move", code, pressed: true });
    const t = setup([event(0), key("KeyW")], { live: true });
    t.player.append([key("KeyW"), key("KeyD")]);
    t.player.append([key("KeyA")]);
    t.player.seek(1_000);
    const codes = t.driver.apply.mock.calls.map(([e]) => (e as { code?: string }).code);
    expect(codes).toEqual([undefined, "KeyW", "KeyD", "KeyA"]);
  });

  it("sorts a batch that arrives out of order", () => {
    const t = setup([event(0)], { live: true });
    t.player.append([event(3_000), event(1_000), event(2_000)]);
    t.player.seek(3_000);
    expect(t.applied()).toEqual([0, 1_000, 2_000, 3_000]);
  });

  it("ignores events without a usable timestamp", () => {
    const t = setup(seconds(0, 1_000), { live: true });
    t.player.append([event(0, { ts: undefined }), event(0, { ts: NaN })]);
    expect(t.player.durationMs).toBe(1_000);
  });

  it("stores a late event in order without applying it, until a seek back", () => {
    const t = setup(seconds(0, 10_000), { live: true });
    t.player.play();
    t.frame(1_000);
    expect(t.player.elapsedMs).toBe(5_000);

    // Late, due and future events in one batch.
    t.player.append([event(2_500), event(4_500), event(5_500), event(10_500)]);
    t.frame();
    expect(t.applied()).toEqual(times(seconds(0, 5_000)));
    t.frame(1_000);
    expect(t.applied()).toEqual([...times(seconds(0, 5_000)), 5_500, 6_000]);

    t.player.seek(3_000);
    expect(t.applied()).toEqual([0, 1_000, 2_000, 2_500, 3_000]);
    t.player.seek(5_000);
    expect(t.applied()).toEqual([0, 1_000, 2_000, 2_500, 3_000, 4_000, 4_500, 5_000]);
  });

  it("never moves time zero", () => {
    const t = setup(seconds(0, 10_000), { live: true });
    t.player.seek(4_000);
    t.player.append([event(-500)]);
    expect(t.player.durationMs).toBe(10_000);
    expect(t.player.elapsedMs).toBe(4_000);
    expect(t.applied()[0]).toBe(0);
    t.player.seek(0);
    expect(t.applied()).toEqual([-500, 0]);
  });

  it("starts an empty live session with the first batch", () => {
    const t = setup([], { live: true });
    t.player.play();
    expect(t.player.isPlaying).toBe(true);
    t.frame(30_000);
    expect(t.player.elapsedMs).toBe(0);
    expect(t.complete).not.toHaveBeenCalled();

    t.player.append(seconds(2_000, 10_000)); // time zero is the event at 2000
    expect(t.player.durationMs).toBe(8_000);
    expect(t.player.elapsedMs).toBe(2_000);
    t.frame(1_000);
    expect(t.player.elapsedMs).toBe(3_000);
    expect(t.applied()).toEqual([2_000, 3_000, 4_000, 5_000]);
  });

  it("replays a session that has no length without leaving the loop running", () => {
    const t = setup([event(0)]);
    t.player.play();
    t.frame();
    expect(t.complete).toHaveBeenCalledTimes(1);
    t.player.play();
    expect(t.driver.reset).toHaveBeenCalledTimes(1);
    expect(t.player.isPlaying).toBe(false);
    expect(t.complete).toHaveBeenCalledTimes(2);
  });

  it("does not start an empty recorded session", () => {
    const t = setup([]);
    t.player.play();
    expect(t.player.isPlaying).toBe(false);
  });

  it("stays cheap on a long session: only events near the batch are read", () => {
    let reads = 0;
    const counted = (at: number): AnyEvent =>
      Object.defineProperty(event(at), "ts", {
        enumerable: true,
        get: () => {
          reads++;
          return BASE + at;
        },
      });
    const history = Array.from({ length: 50_000 }, (_, i) => counted(i * 100));
    const t = setup(history, { live: true });
    reads = 0;
    t.player.append(seconds(4_998_000, 5_003_000));
    expect(t.player.durationMs).toBe(5_003_000);
    expect(reads).toBeLessThan(500);
  });
});

describe("speed", () => {
  it("changes mid-playback without a jump", () => {
    const t = setup(seconds(0, 60_000));
    t.player.play();
    t.frame(1_000);
    t.wait(500); // at the old speed, not drawn yet
    t.player.setSpeed(4);
    expect(t.player.speed).toBe(4);
    t.frame();
    expect(t.player.elapsedMs).toBe(1_500);
    t.frame(500);
    expect(t.player.elapsedMs).toBe(3_500);
    expect(t.applied()).toEqual([0, 1_000, 2_000, 3_000]);
  });

  it("rejects a speed that is not a positive number", () => {
    const t = setup(seconds(0, 1_000));
    for (const speed of [0, -1, NaN, Infinity]) {
      expect(() => t.player.setSpeed(speed)).toThrow(RangeError);
    }
    expect(t.player.speed).toBe(1);
  });
});

describe("listeners", () => {
  it("calls the options callbacks and every on() listener, until unsubscribed", () => {
    const onProgress = vi.fn();
    const onComplete = vi.fn();
    const t = setup(seconds(0, 2_000), { onProgress, onComplete });
    const first = vi.fn();
    const second = vi.fn();
    const off = t.player.on("progress", first);
    t.player.on("progress", second);

    t.player.update(1_000);
    off();
    t.player.update(5_000);

    expect(onProgress.mock.calls).toEqual([
      [1_000, 2_000],
      [2_000, 2_000],
    ]);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(t.complete).toHaveBeenCalledTimes(1);
  });

  it("runs one loop when playback restarts from the complete callback", () => {
    const t = setup(seconds(0, 1_000));
    t.player.on("complete", () => t.player.play());
    t.player.play();
    for (let i = 0; i < 5; i++) t.frame(1_000);
    expect(t.frames.size).toBe(1);
  });
});
