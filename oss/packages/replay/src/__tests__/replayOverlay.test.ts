// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SceneProjector } from "@uptimizr/overlay";
import type { AnyEvent } from "@uptimizr/schema";
import { createReplaySession, type ReplaySession } from "../session.js";
import type { ReplayOverlayOptions } from "../overlay/replayOverlay.js";
import type { ReplaySource } from "../source/types.js";

const BASE = 1_000_000;
const CURSOR_RADIUS = 5;

/** What the last redraw put on the overlay. */
let drawn: {
  cursor?: [number, number];
  ripples: [number, number][];
  label?: string;
  heat: boolean;
};
let redraws: number;

/** A 2D context that records marks instead of pixels. */
function makeContext() {
  let arc: [number, number] = [0, 0];
  let filled = false;
  const nothing = (): void => {};
  return {
    canvas: null,
    globalAlpha: 1,
    save: nothing,
    restore: nothing,
    setTransform: nothing,
    beginPath: () => (filled = false),
    roundRect: nothing,
    clearRect: () => {
      redraws += 1;
      drawn = { ripples: [], heat: false };
    },
    arc: (x: number, y: number) => (arc = [x, y]),
    fill: () => (filled = true),
    stroke: () => {
      if (filled) drawn.cursor = arc;
      else drawn.ripples.push(arc);
    },
    measureText: (text: string) => ({ width: text.length * 6 }),
    fillText: (text: string) => (drawn.label = text),
    drawImage: () => (drawn.heat = true),
    createImageData: (width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
    }),
    putImageData: nothing,
  };
}

/** A projector whose world is the canvas: x and y are pixels. */
function makeProjector(width = 800, height = 400) {
  const canvas = document.createElement("canvas");
  const resize = (w: number, h: number): void => {
    Object.defineProperty(canvas, "clientWidth", { configurable: true, value: w });
    Object.defineProperty(canvas, "clientHeight", { configurable: true, value: h });
  };
  resize(width, height);
  document.body.append(canvas);
  return {
    canvas,
    resize,
    project: vi.fn<SceneProjector["project"]>(([x, y]) => ({ x, y, depth: 1 })),
    onFrame: () => () => {},
    viewVersion: () => canvas.clientWidth + view,
    dispose: vi.fn(),
  };
}
/** Added to the view version: the camera moved. */
let view = 0;

/** `at` is in ms since the start of the session. */
function event(at: number, type: AnyEvent["type"], fields: Record<string, unknown> = {}): AnyEvent {
  return {
    type,
    ts: BASE + at,
    projectId: "p",
    sessionId: "s",
    sdkVersion: "1",
    ...fields,
  } as never;
}
const camera = (at: number, fields = {}): AnyEvent => event(at, "camera_sample", fields);
const move = (at: number, fields: Record<string, unknown>): AnyEvent =>
  event(at, "pointer_move", fields);
const click = (at: number, x: number, fields = {}): AnyEvent =>
  event(at, "pointer_click", { hitPoint: [x, 10, 0], ...fields });

const open: ReplaySession[] = [];

async function setup(
  events: AnyEvent[],
  overlay: ReplayOverlayOptions,
  extra: { live?: boolean; speed?: number; projector?: ReturnType<typeof makeProjector> } = {},
) {
  const projector = extra.projector ?? makeProjector();
  let deliver: (events: readonly AnyEvent[]) => void = () => {};
  const source: ReplaySource = {
    async *backfill() {
      yield* events;
    },
    isLive: async () => true,
    follow: (onEvents) => {
      deliver = onEvents;
      return () => {};
    },
  };
  const driver = { reset: vi.fn(), apply: vi.fn() };
  const replay = await createReplaySession({
    driver,
    source,
    overlay,
    projector,
    live: extra.live,
    speed: extra.speed,
    onWarning: () => {},
  });
  open.push(replay);
  return { replay, projector, deliver: (batch: AnyEvent[]) => deliver(batch) };
}

const tick = (ms = 34): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const overlays = (): number => document.querySelectorAll("[data-uptimizr-overlay]").length;

beforeEach(() => {
  vi.useFakeTimers();
  drawn = { ripples: [], heat: false };
  redraws = 0;
  view = 0;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => makeContext() as never,
  );
});

afterEach(() => {
  for (const replay of open.splice(0)) replay.dispose();
  expect(overlays()).toBe(0);
  expect(vi.getTimerCount(), "timers left behind").toBe(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("cursor", () => {
  const cursor = { radius: CURSOR_RADIUS };

  it("is where the newest pointer event put it, after any seek", async () => {
    const events = [0, 1000, 2000, 3000].map((at) => move(at, { hitPoint: [at / 10, 50, 0] }));
    const { replay } = await setup([camera(0), ...events, camera(4000)], { cursor });
    replay.pause();
    for (const at of [2500, 500, 4000, 0, 1000]) {
      replay.seek(at);
      await tick();
      expect(drawn.cursor, `at ${at}`).toEqual([Math.min(3000, at - (at % 1000)) / 10, 50]);
    }
    replay.stop();
    await tick();
    expect(drawn.cursor).toBeUndefined();
  });

  it("stays on the canvas while the camera moves, at the visitor's aspect ratio", async () => {
    // A phone in portrait, replayed on a canvas of 800 x 400.
    const pointer = move(10, { screen: [0.9, 0.25], hitPoint: [1, 2, 0] });
    const { projector } = await setup([camera(0, { aspect: 0.5 }), pointer], { cursor });
    await tick();
    expect(drawn.cursor![0]).toBeCloseTo((0.5 + (0.4 * 0.5) / 2) * 800);
    expect(drawn.cursor![1]).toBe(100);

    projector.resize(400, 400); // also when the canvas changes while nothing plays
    await tick();
    expect(drawn.cursor![0]).toBeCloseTo((0.5 + (0.4 * 0.5) / 1) * 400);
  });

  it("uses the hit point when the aspect ratio is unknown, except in the center", async () => {
    const { replay } = await setup(
      [
        camera(0),
        move(1000, { screen: [0.9, 0.25], hitPoint: [7, 8, 0] }),
        move(2000, { screen: [0.5, 0.5], hitPoint: [7, 8, 0] }), // pointer lock
        move(3000, { screen: [0.9, 0.25] }), // nothing hit: the best there is
      ],
      { cursor },
    );
    const at = async (ms: number) => {
      replay.seek(ms);
      await tick();
      return drawn.cursor;
    };
    expect(await at(1000)).toEqual([7, 8]);
    expect(await at(2000)).toEqual([400, 200]);
    expect(await at(3000)).toEqual([720, 100]);
  });
});

describe("clicks", () => {
  const clicks = true;

  it("ripple as they play, at the point that was hit", async () => {
    const pointer = { screen: [0.1, 0.1] };
    await setup([camera(0, { aspect: 2 }), click(1000, 300, pointer), camera(9000)], { clicks });
    await tick(900);
    expect(drawn.ripples).toEqual([]);
    await tick(200);
    expect(drawn.ripples).toEqual([[300, 10]]);
    await tick(900);
    expect(drawn.ripples).toEqual([]);
  });

  it("do not ripple when a seek passes them, except those around the new position", async () => {
    const many = Array.from({ length: 300 }, (_, i) => click(i * 100, i));
    const { replay } = await setup([camera(0), ...many, camera(60_000)], { clicks });
    replay.pause();

    replay.seek(50_000); // long after the last one
    await tick();
    expect(drawn.ripples).toEqual([]);

    replay.seek(10_050); // back: clicks 94 to 100 are less than 700 ms old
    await tick();
    expect(drawn.ripples.map(([x]) => x)).toEqual([94, 95, 96, 97, 98, 99, 100]);
    replay.seek(10_049); // twice within a frame, as when scrubbing, and none of them twice
    replay.seek(10_048);
    await tick();
    expect(drawn.ripples).toHaveLength(7);

    replay.seek(12_000); // ahead: the ripples on show are gone at once, although they last 700 ms
    await tick();
    expect(drawn.ripples.map(([x]) => x)).toEqual([114, 115, 116, 117, 118, 119, 120]);
    replay.seek(40_000);
    await tick();
    expect(drawn.ripples).toEqual([]);
    replay.seek(0);
    await tick();
    expect(drawn.ripples.map(([x]) => x)).toEqual([0]);
  });

  it("all ripple at high speed, although each frame passes a lot of time", async () => {
    const seen = new Set<number>();
    const many = Array.from({ length: 50 }, (_, i) => click(i * 1000, i));
    await setup([camera(0), ...many, camera(60_000)], { clicks }, { speed: 64 });
    for (let i = 0; i < 70; i++) {
      await tick(16);
      for (const [x] of drawn.ripples) seen.add(x);
    }
    expect(seen.size).toBe(50);
  });

  it("do not ripple for what happened before a live session was joined", async () => {
    const before = Array.from({ length: 100 }, (_, i) => click(i * 100, i));
    const { deliver } = await setup(
      [camera(0), ...before, camera(20_000)],
      { clicks },
      { live: true },
    );
    await tick();
    expect(drawn.ripples).toEqual([]);
    deliver([click(20_500, 777)]);
    await tick(6600);
    expect(drawn.ripples).toEqual([[777, 10]]);
  });

  it("ripple in a live session that started empty", async () => {
    const { deliver } = await setup([], { clicks }, { live: true });
    await tick(500);
    deliver([camera(0), click(300, 5)]);
    await tick(400);
    expect(drawn.ripples).toEqual([[5, 10]]);
  });

  it("without a hit point ripple at the place on the canvas", async () => {
    const pointer = { hitPoint: undefined, screen: [0.75, 0.5] };
    await setup([camera(0, { aspect: 1 }), click(10, 0, pointer)], { clicks });
    await tick();
    expect(drawn.ripples).toEqual([[500, 200]]);
  });
});

describe("mesh label", () => {
  it("names the mesh under the pointer, or the one used last", async () => {
    const { replay } = await setup(
      [
        camera(0),
        move(1000, { screen: [0.5, 0.5], hitPoint: [10, 100, 0], hitMesh: "door" }),
        move(2000, { screen: [0.5, 0.6] }),
        event(3000, "mesh_interaction", { mesh: "lamp", kind: "pick", point: [20, 100, 0] }),
        event(4000, "mesh_interaction", { mesh: "knob", kind: "grab" }), // no point: same place
      ],
      { meshLabel: true },
    );
    const labels: (string | undefined)[] = [];
    for (const at of [4000, 3000, 2000, 1000, 0, 1500]) {
      replay.seek(at);
      await tick();
      labels.push(drawn.label);
    }
    expect(labels).toEqual(["knob", "lamp", undefined, "door", undefined, "door"]);
  });
});

describe("heat so far", () => {
  const heat = true;

  it("covers the moves and clicks up to the playhead, after any seek", async () => {
    const { replay, projector } = await setup(
      [
        camera(0),
        move(1000, { hitPoint: [1, 0, 0] }),
        move(1500, { screen: [0.5, 0.5] }), // hit nothing
        event(2000, "pointer_down", { hitPoint: [2, 0, 0] }),
        event(2000, "pointer_up", { hitPoint: [2, 0, 0] }),
        click(2000, 2),
        move(3000, { hitPoint: [3, 0, 0] }),
      ],
      { heat },
    );
    replay.pause();
    const points = async (at: number) => {
      projector.project.mockClear();
      replay.seek(at);
      await tick();
      return projector.project.mock.calls.map(([[x]]) => x);
    };
    expect(await points(3000)).toEqual([1, 2, 3]);
    expect(await points(1200)).toEqual([1]);
    expect(await points(2100)).toEqual([1, 2]);
    expect(drawn.heat).toBe(true);
    expect(await points(0)).toEqual([]);
    expect(drawn.heat).toBe(false);
  });

  it("projects a limited number of points, however long the session is", async () => {
    const moves = Array.from({ length: 20_000 }, (_, i) =>
      move(i, { hitPoint: [Math.cos(i) * 5, i / 5000, Math.sin(i) * 5] }),
    );
    const { replay, projector } = await setup([camera(0), ...moves], { heat });
    replay.seek(20_000);
    await tick();
    projector.project.mockClear();
    view += 1;
    await tick();
    expect(projector.project.mock.calls.length).toBeGreaterThan(500);
    expect(projector.project.mock.calls.length).toBeLessThanOrEqual(2000);
  });
});

describe("the overlay", () => {
  it("draws once per frame, and not at all while nothing happens", async () => {
    const moves = Array.from({ length: 500 }, (_, i) => move(i, { hitPoint: [i, 0, 0] }));
    const { replay } = await setup([camera(0), ...moves], {
      cursor: true,
      clicks: true,
      meshLabel: true,
      heat: true,
    });
    replay.pause();
    await tick(); // the first draw of the new layers
    redraws = 0;
    replay.seek(499);
    replay.seek(100);
    replay.seek(400);
    expect(redraws).toBe(0);
    await tick(16);
    await tick(16);
    expect(redraws).toBe(1);
    await tick(1000);
    expect(redraws).toBe(1);
  });

  it("is removed with the session, and so is the projector", async () => {
    const { replay, projector } = await setup([camera(0)], { cursor: true });
    expect(overlays()).toBe(1);
    replay.dispose();
    expect(overlays()).toBe(0);
    expect(projector.dispose).toHaveBeenCalledOnce();
  });

  it("adds nothing to the page when every layer is off", async () => {
    await setup([camera(0)], { cursor: false });
    expect(overlays()).toBe(0);
  });

  it("needs a projector", async () => {
    const source: ReplaySource = {
      async *backfill() {},
      isLive: async () => false,
      follow: vi.fn(),
    };
    const driver = { reset: vi.fn(), apply: vi.fn(), dispose: vi.fn() };
    const client = { pause: vi.fn(), resume: vi.fn() };
    await expect(
      createReplaySession({ driver, source, client, overlay: { cursor: true } }),
    ).rejects.toThrow("needs a `projector`");
    expect(driver.dispose).toHaveBeenCalledOnce();
    expect(client.pause).not.toHaveBeenCalled();
  });
});
