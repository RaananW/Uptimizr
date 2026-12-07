import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { ReplayAccessError } from "../errors.js";
import { createReplaySession, type ReplaySessionOptions } from "../session.js";
import type { LiveHooks, ReplaySource } from "../source/types.js";
import {
  event,
  EVENTS,
  FakeCollector,
  PRESENCE,
  range,
  refuse,
  SESSION,
  TAIL,
} from "./fakeCollector.js";

const tick = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

/** One camera sample per second, `from` and `to` inclusive. */
const seconds = (from: number, to: number): AnyEvent[] =>
  range(from, to).map((e) => ({ ...e, ts: e.ts * 1000 }));

/** Records the order of everything the session does to the host. */
function makeHost() {
  const log: string[] = [];
  const applied: number[] = [];
  const driver = {
    reset: vi.fn(() => {
      log.push("reset");
      applied.length = 0;
    }),
    apply: vi.fn((e: AnyEvent) => {
      applied.push(e.ts);
    }),
    dispose: vi.fn(() => log.push("driver.dispose")),
  };
  const client = {
    isPaused: false,
    pause: vi.fn(() => {
      client.isPaused = true;
      log.push("pause");
    }),
    resume: vi.fn(() => {
      client.isPaused = false;
      log.push("resume");
    }),
  };
  return { log, applied, driver, client };
}

/** A source without a network, with its hooks in reach. */
function makeSource(events: AnyEvent[] = seconds(1, 3), live = false) {
  const stop = vi.fn();
  let deliver: (events: readonly AnyEvent[]) => void = () => {};
  let hooks: LiveHooks = {};
  const source = {
    async *backfill() {
      yield* events;
    },
    isLive: vi.fn(async () => live),
    follow: vi.fn((onEvents: typeof deliver, given: LiveHooks = {}) => {
      deliver = onEvents;
      hooks = given;
      return stop;
    }),
  } satisfies ReplaySource;
  return {
    source,
    stop,
    deliver: (batch: readonly AnyEvent[]) => deliver(batch),
    status: (status: Parameters<NonNullable<LiveHooks["onStatus"]>>[0]) => hooks.onStatus?.(status),
    fail: (error: ReplayAccessError) => hooks.onError?.(error),
  };
}

const unhandled = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  unhandled.mockReset();
  process.on("unhandledRejection", unhandled);
});

afterEach(async () => {
  expect(vi.getTimerCount(), "timers left behind").toBe(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
  await new Promise((resolve) => setTimeout(resolve, 0));
  process.off("unhandledRejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});

describe("a recorded session", () => {
  it("loads, plays by itself from the start and completes", async () => {
    const { driver, applied } = makeHost();
    const { source } = makeSource(seconds(1, 3));
    const replay = await createReplaySession({ driver, source });
    const complete = vi.fn();
    replay.on("complete", complete);

    expect(replay).toMatchObject({
      isPlaying: true,
      durationMs: 2000,
      elapsedMs: 0,
      mode: "review",
      canFollow: false,
      status: "idle",
      speed: 1,
    });
    expect(applied).toEqual([]);
    await tick(1100);
    expect(applied).toEqual([1000, 2000]);
    await tick(1000);
    expect(applied).toEqual([1000, 2000, 3000]);
    expect(complete).toHaveBeenCalledOnce();
    expect(source.isLive).not.toHaveBeenCalled();
    expect(source.follow).not.toHaveBeenCalled();
    replay.dispose();
  });

  it("starts paused at time zero when paused right away", async () => {
    const { driver } = makeHost();
    const replay = await createReplaySession({ driver, source: makeSource().source });
    replay.pause();
    await tick(5000);
    expect(driver.apply).not.toHaveBeenCalled();
    replay.dispose();
  });

  it("passes speed on, and the controls reach the player", async () => {
    const { driver, applied } = makeHost();
    const { source } = makeSource(seconds(0, 10));
    const replay = await createReplaySession({ driver, source, speed: 4 });
    await tick(1010);
    expect(applied).toEqual([0, 1000, 2000, 3000, 4000]);
    replay.seek(2000);
    expect(applied).toEqual([0, 1000, 2000]);
    replay.setSpeed(1);
    expect(replay.speed).toBe(1);
    expect(() => replay.setSpeed(0)).toThrow(RangeError);
    replay.append(seconds(11, 11));
    expect(replay.durationMs).toBe(11_000);
    expect(replay.startTs).toBe(0);
    expect(replay.events.map((e) => e.ts)).toEqual(seconds(0, 11).map((e) => e.ts));
    replay.stop();
    expect(replay).toMatchObject({ isPlaying: false, elapsedMs: 0 });
    replay.play();
    expect(replay.isPlaying).toBe(true);
    replay.dispose();
  });
});

describe("live", () => {
  it('"auto" follows a session that is live, and "true" does so without asking', async () => {
    for (const live of ["auto", true] as const) {
      const { driver } = makeHost();
      const { source } = makeSource(seconds(0, 20), true);
      const replay = await createReplaySession({ driver, source, live });
      expect(source.isLive).toHaveBeenCalledTimes(live === "auto" ? 1 : 0);
      expect(source.follow).toHaveBeenCalledOnce();
      expect(replay).toMatchObject({ mode: "follow", canFollow: true, elapsedMs: 14_000 });
      replay.dispose();
    }
  });

  it('"auto" plays a session that is not live from the start', async () => {
    const { driver } = makeHost();
    const { source } = makeSource(seconds(0, 20), false);
    const replay = await createReplaySession({ driver, source, live: "auto" });
    expect(source.follow).not.toHaveBeenCalled();
    expect(replay).toMatchObject({ mode: "review", canFollow: false, elapsedMs: 0 });
    replay.dispose();
  });

  it('"auto" asks while loading, so a session that ends meanwhile is followed to its end', async () => {
    const { driver } = makeHost();
    const { source } = makeSource(seconds(0, 20), true);
    let loaded = false;
    source.isLive.mockImplementation(async () => !loaded);
    const backfill = source.backfill;
    source.backfill = async function* () {
      yield* backfill();
      loaded = true;
    };
    const replay = await createReplaySession({ driver, source, live: "auto" });
    expect(source.follow).toHaveBeenCalledOnce();
    replay.dispose();
  });

  it('"auto" does not wait for the answer once the session has ended', async () => {
    const { driver } = makeHost();
    const { source } = makeSource([...seconds(0, 2), event(3000, "session_end")]);
    source.isLive.mockReturnValue(new Promise(() => {}));
    const replay = await createReplaySession({ driver, source, live: "auto" });
    expect(replay.mode).toBe("review");
    replay.dispose();
  });

  it('"auto" plays the recording, with a warning, when it can\'t find out', async () => {
    const { driver } = makeHost();
    const { source } = makeSource();
    source.isLive.mockRejectedValue(new ReplayAccessError("network", { status: 503 }));
    const onWarning = vi.fn();
    const replay = await createReplaySession({ driver, source, live: "auto", onWarning });
    expect(onWarning).toHaveBeenCalledOnce();
    expect(onWarning.mock.calls[0]![0]).toMatch(
      /whether the session is live.*LIVE_MAX_CONNECTIONS/,
    );
    expect(replay).toMatchObject({ mode: "review", isPlaying: true });
    replay.dispose();
  });

  it("plays appended events, reports the status and completes on ended", async () => {
    const { driver, applied } = makeHost();
    const live = makeSource(seconds(0, 10), true);
    const onStatus = vi.fn();
    const replay = await createReplaySession({
      driver,
      source: live.source,
      live: true,
      liveDelayMs: 2000,
      onStatus,
    });
    const complete = vi.fn();
    replay.on("complete", complete);
    live.status("connecting");
    live.status("open");
    expect(replay.status).toBe("open");
    await tick(20);
    expect(applied.at(-1)).toBe(8000);
    live.deliver(seconds(11, 12));
    await tick(4100);
    expect(applied.at(-1)).toBe(12_000);
    expect(complete).not.toHaveBeenCalled();

    live.status("ended"); // without a session_end, as after a crash
    expect(complete).toHaveBeenCalledOnce();
    expect(replay).toMatchObject({ canFollow: false, mode: "review", status: "ended" });
    expect(onStatus.mock.calls.flat()).toEqual(["connecting", "open", "ended"]);
    replay.dispose();
  });

  it("starts with the first event when there are none yet", async () => {
    const { driver, applied } = makeHost();
    const live = makeSource([], true);
    const onWarning = vi.fn();
    const replay = await createReplaySession({
      driver,
      source: live.source,
      live: true,
      onWarning,
    });
    expect(onWarning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("no events yet"));
    await tick(3000);
    live.deliver(seconds(50, 51));
    await tick(1100);
    expect(applied).toEqual([50_000, 51_000]);
    replay.dispose();
  });

  it("reports a final refusal, then finishes what it has", async () => {
    const { driver } = makeHost();
    const live = makeSource(seconds(0, 10), true);
    const onError = vi.fn();
    const replay = await createReplaySession({ driver, source: live.source, live: true, onError });
    const complete = vi.fn();
    replay.on("complete", complete);
    live.status("open");
    const error = new ReplayAccessError("unauthorized");
    live.fail(error);
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect(replay.status).toBe("idle");
    expect(complete).not.toHaveBeenCalled(); // still 6 s behind the newest event
    await tick(6100);
    expect(complete).toHaveBeenCalledOnce();
    expect(replay.canFollow).toBe(false);
    replay.dispose();
  });

  it("logs a final refusal when nobody listens", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const live = makeSource(seconds(0, 10), true);
    const replay = await createReplaySession({ ...makeHost(), source: live.source, live: true });
    const error = new ReplayAccessError("retention_off");
    live.fail(error);
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("can't follow"), error);
    replay.dispose();
  });
});

describe("with a collector", () => {
  let collector: FakeCollector;
  beforeEach(() => {
    collector = new FakeCollector();
  });
  const options = (extra: Partial<ReplaySessionOptions> = {}) => {
    const host = makeHost();
    return {
      ...host,
      onWarning: vi.fn(),
      source: {
        endpoint: "https://c.example",
        sessionId: SESSION,
        getToken: async () => "token",
        fetchImpl: collector.fetch,
      },
      ...extra,
    };
  };

  it("fills the gap between loading and following, also one too long for the live tail", async () => {
    for (const missed of [3, 1000]) {
      collector = new FakeCollector();
      collector.ingest(range(1, 500));
      const opts = options({ live: "auto", liveDelayMs: 100_000 });
      collector.answer[TAIL] = () => {
        // Sent after the session was loaded, before the tail is open. The tail starts with
        // the last 200 events only.
        collector.answer[TAIL] = undefined;
        collector.ingest(range(501, 500 + missed));
        return undefined;
      };
      const replay = await createReplaySession(opts);
      const seen: number[] = [];
      replay.on("append", (events) => seen.push(...events.map((e) => e.ts)));
      await tick(50);
      expect(replay.status).toBe("open");
      collector.ingest(range(501 + missed, 510 + missed));
      await tick(50);
      expect(seen.sort((a, b) => a - b)).toEqual(range(501, 510 + missed).map((e) => e.ts));

      replay.seek(0);
      replay.seek(replay.durationMs);
      expect(opts.applied).toEqual(range(1, 510 + missed).map((e) => e.ts));
      replay.dispose();
      await tick();
      expect(collector.openTails).toBe(0);
    }
  });

  it("follows to the session_end", async () => {
    collector.ingest(seconds(1, 5));
    const opts = options({ live: "auto", liveDelayMs: 1000 });
    const replay = await createReplaySession(opts);
    const complete = vi.fn();
    replay.on("complete", complete);
    await tick(100);
    collector.ingest([...seconds(6, 7), event(7500, "session_end")]);
    await tick(5000);
    expect(complete).toHaveBeenCalledOnce();
    expect(replay.status).toBe("ended");
    expect(opts.applied.at(-1)).toBe(7500);
    replay.dispose();
  });

  it("rejects with the refusal, after resuming the client and disposing the driver", async () => {
    collector.answer[EVENTS] = () => refuse(403, "retention_off");
    collector.answer[PRESENCE] = () => refuse(403, "retention_off");
    const opts = options({ live: "auto" });
    await expect(
      createReplaySession(opts).catch((err: unknown) => {
        opts.log.push("rejected");
        throw err;
      }),
    ).rejects.toMatchObject({ reason: "retention_off", status: 403 });
    expect(opts.log).toEqual(["pause", "driver.dispose", "resume", "rejected"]);
    expect(opts.onWarning).not.toHaveBeenCalled();
  });

  it("disposing closes the live connection", async () => {
    collector.ingest(seconds(1, 3));
    const replay = await createReplaySession(options({ live: true }));
    await tick(50);
    expect(collector.openTails).toBe(1);
    replay.dispose();
    await tick();
    expect(collector.openTails).toBe(0);
  });
});

describe("the client", () => {
  it("is paused from before loading until everything else is disposed", async () => {
    const { driver, client, log } = makeHost();
    const { source } = makeSource();
    const backfill = source.backfill;
    source.backfill = async function* () {
      log.push("load");
      yield* backfill();
    };
    const replay = await createReplaySession({ driver, source, client });
    expect(log).toEqual(["pause", "load"]);
    await tick(5000); // playback completes
    expect(client.isPaused).toBe(true);
    replay.dispose();
    replay.dispose();
    expect(log).toEqual(["pause", "load", "reset", "driver.dispose", "resume"]);
  });

  it("stays paused if it was before, also when loading fails", async () => {
    const { driver, client } = makeHost();
    client.isPaused = true;
    const replay = await createReplaySession({ driver, client, source: makeSource().source });
    replay.dispose();
    const broken = makeSource().source;
    broken.backfill = () => {
      throw new Error("no");
    };
    await expect(createReplaySession({ driver, client, source: broken })).rejects.toThrow("no");
    expect(client.pause).not.toHaveBeenCalled();
    expect(client.resume).not.toHaveBeenCalled();
  });

  it("needs no isPaused", async () => {
    const client = { pause: vi.fn(), resume: vi.fn() };
    const { driver } = makeHost();
    const replay = await createReplaySession({ driver, client, source: makeSource().source });
    expect(client.pause).toHaveBeenCalledOnce();
    replay.dispose();
    expect(client.resume).toHaveBeenCalledOnce();
  });
});

describe("warnings", () => {
  it("names an empty session and one without camera_sample", async () => {
    const custom = { ...event(1), type: "custom", name: "x" } as AnyEvent;
    const onWarning = vi.fn();
    for (const [events, text] of [
      [[], "no events, so there is nothing"],
      [[custom], "1 events but no camera_sample, so the camera won't move"],
    ] as const) {
      const { source } = makeSource([...events]);
      (await createReplaySession({ ...makeHost(), source, onWarning })).dispose();
      expect(onWarning).toHaveBeenLastCalledWith(expect.stringContaining(text));
    }
    const { source } = makeSource();
    (await createReplaySession({ ...makeHost(), source, onWarning })).dispose();
    expect(onWarning).toHaveBeenCalledTimes(2);
  });

  it("go to console.warn by default", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    (await createReplaySession({ ...makeHost(), source: makeSource([]).source })).dispose();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^\[UptimizrReplay\] the session has no events/),
    );
  });
});

describe("dispose", () => {
  it("stops following, resets the scene and makes every control inert", async () => {
    const { driver, applied } = makeHost();
    const live = makeSource(seconds(0, 10), true);
    const onStatus = vi.fn();
    const onError = vi.fn();
    const replay = await createReplaySession({
      driver,
      source: live.source,
      live: true,
      onStatus,
      onError,
    });
    const listener = vi.fn();
    for (const type of ["mode", "progress", "complete", "append"] as const)
      replay.on(type, listener);
    await tick(100);
    listener.mockClear();
    replay.dispose();

    expect(live.stop).toHaveBeenCalledOnce();
    expect(driver.dispose).toHaveBeenCalledOnce();
    expect(replay).toMatchObject({ isPlaying: false, canFollow: false, status: "idle" });
    replay.play();
    replay.goLive();
    replay.seek(5000);
    replay.append(seconds(11, 12));
    replay.setSpeed(2);
    replay.end();
    live.deliver(seconds(13, 14)); // a source that doesn't stop at once
    live.status("ended");
    live.fail(new ReplayAccessError("unauthorized"));
    replay.on("progress", listener)();
    await tick(1000);
    expect(applied).toEqual([]);
    expect(driver.reset).toHaveBeenCalledOnce();
    expect(listener).not.toHaveBeenCalled();
    expect(onStatus).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("tells its listeners last, when the host has everything back", async () => {
    const { log, driver, client } = makeHost();
    const replay = await createReplaySession({ driver, client, source: makeSource().source });
    vi.spyOn(console, "error").mockImplementation(() => {});
    replay.on("dispose", () => {
      throw new Error("host");
    });
    replay.on("dispose", () => log.push(`disposed ${replay.isDisposed}`));
    replay.on("dispose", () => log.push("removed"))();
    expect(replay.isDisposed).toBe(false);
    log.length = 0;
    replay.dispose();
    replay.dispose();
    expect(log).toEqual(["reset", "driver.dispose", "resume", "disposed true"]);
  });

  it("works from a driver callback in the middle of a step", async () => {
    const { driver, applied, log } = makeHost();
    const { source } = makeSource(seconds(0, 10));
    const replay = await createReplaySession({ driver, source });
    driver.apply.mockImplementation((e) => {
      applied.push(e.ts);
      if (e.ts === 4000) replay.dispose();
    });
    replay.seek(8000);
    expect(applied).toEqual([]); // reset by dispose(), and nothing applied after it
    expect(driver.apply).toHaveBeenCalledTimes(5);
    expect(log).toEqual(["reset", "driver.dispose"]);
    await tick(1000);
    expect(driver.apply).toHaveBeenCalledTimes(5);
  });

  it("works from a callback while play() starts over", async () => {
    const { driver } = makeHost();
    const { source } = makeSource(seconds(0, 3));
    const replay = await createReplaySession({ driver, source });
    await tick(4000);
    driver.apply.mockImplementation(() => replay.dispose());
    replay.play();
    expect(replay.isPlaying).toBe(false); // afterEach checks that no frame is scheduled
  });

  it("works from every other callback", async () => {
    for (const from of ["progress", "append", "complete", "mode", "status", "error"] as const) {
      const { driver, client } = makeHost();
      const live = makeSource(seconds(0, 10), true);
      const later = vi.fn();
      const end = (): void => {
        replay.dispose();
        replay.on("progress", later);
      };
      const replay = await createReplaySession({
        driver,
        client,
        source: live.source,
        live: true,
        onStatus: () => from === "status" && end(),
        onError: () => from === "error" && end(),
      });
      if (from !== "status" && from !== "error") replay.on(from, end);
      await tick(20);
      live.deliver(seconds(11, 12));
      replay.pause();
      replay.goLive();
      live.status("open");
      if (from === "error") live.fail(new ReplayAccessError("unauthorized"));
      live.status("ended");
      await tick(20_000);
      expect(driver.dispose, from).toHaveBeenCalledOnce();
      expect(client.resume, from).toHaveBeenCalledOnce();
      expect(live.stop, from).toHaveBeenCalledOnce();
      expect(later).not.toHaveBeenCalled();
    }
  });

  it("runs every step although one throws", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { driver, client } = makeHost();
    driver.reset.mockImplementation(() => {
      throw new Error("reset");
    });
    driver.dispose.mockImplementation(() => {
      throw new Error("dispose");
    });
    const replay = await createReplaySession({ driver, client, source: makeSource().source });
    replay.dispose();
    expect(client.resume).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledTimes(2);
  });
});

describe("signal", () => {
  it("aborts a load that hangs, and cleans up before the promise rejects", async () => {
    const { driver, client, log } = makeHost();
    const controller = new AbortController();
    let closed = false;
    let read = 0;
    let next: () => void = () => {};
    const { source } = makeSource();
    source.backfill = async function* () {
      try {
        yield event(1);
        await new Promise<void>((resolve) => (next = resolve));
        for (let ts = 2; ts < 1000; ts++) {
          read += 1;
          yield event(ts);
        }
      } finally {
        closed = true;
      }
    };
    const promise = createReplaySession({
      driver,
      client,
      source,
      live: "auto",
      signal: controller.signal,
    }).catch((err: unknown) => {
      log.push("rejected");
      return err;
    });
    await tick();
    const reason = new Error("unmounted");
    controller.abort(reason);
    expect(client.isPaused).toBe(false);
    expect(await promise).toBe(reason);
    expect(log).toEqual(["pause", "driver.dispose", "resume", "rejected"]);
    next(); // the download stops with the next chunk
    await tick();
    expect(closed).toBe(true);
    expect(read).toBe(1);
    expect(driver.apply).not.toHaveBeenCalled();
  });

  it("does not touch the client when it is aborted from the start", async () => {
    const { driver, client } = makeHost();
    const { source } = makeSource();
    const signal = AbortSignal.abort(new Error("gone"));
    await expect(createReplaySession({ driver, client, source, signal })).rejects.toThrow("gone");
    expect(driver.dispose).toHaveBeenCalledOnce();
    expect(client.pause).not.toHaveBeenCalled();
  });

  it("is the same as dispose() later on", async () => {
    const { driver, client } = makeHost();
    const controller = new AbortController();
    const live = makeSource(seconds(0, 10), true);
    const replay = await createReplaySession({
      driver,
      client,
      source: live.source,
      live: true,
      signal: controller.signal,
    });
    controller.abort();
    expect(live.stop).toHaveBeenCalledOnce();
    expect(driver.dispose).toHaveBeenCalledOnce();
    expect(client.resume).toHaveBeenCalledOnce();
    expect(replay.isPlaying).toBe(false);
  });

  it("stops a source that is aborted from inside follow()", async () => {
    const { driver } = makeHost();
    const controller = new AbortController();
    const { source, stop } = makeSource(seconds(0, 10), true);
    source.follow.mockImplementation(() => {
      controller.abort(new Error("now"));
      return stop;
    });
    await expect(
      createReplaySession({ driver, source, live: true, signal: controller.signal }),
    ).rejects.toThrow("now");
    expect(stop).toHaveBeenCalledOnce();
  });
});
