import { afterEach, describe, expect, it, vi } from "vitest";

import type { SceneProxyMesh } from "../../../../api";
import type { LiveEvent } from "../../../../live";
import { createReplayScene } from "../controller";
import {
  extractTracks,
  TRAIL_MS,
  type CameraPose,
  type Glow,
  type ReplayEventLike,
  type Segment,
} from "../model";
import type { TimelineLane } from "../timeline";
import type { ReplayCallbacks, ReplayRenderer, ReplaySceneInputs } from "../types";

vi.mock("../../../lib/sceneProxies", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mergeSceneProxies: vi.fn(async () => []),
}));

/** A renderer that records what it was asked to draw. */
function fakeRenderer() {
  const calls = {
    proxies: [] as string[][],
    proxiesVisible: [] as boolean[],
    actors: [] as { rgb: readonly number[]; at: ([number, number, number] | null)[] }[],
    camera: [] as { pose: CameraPose | null; follow: boolean }[],
    trails: 0,
    /** The rays and the glow of the last drawn frame. */
    rays: [] as readonly Segment[],
    glow: null as Glow | null,
    persistentMarks: 0,
    loop: null as null | { beforeFrame(now: number): boolean; afterRender(): void },
    disposed: false,
    modelDisposed: 0,
    framed: null as null | { target: number[]; radius: number },
  };
  const renderer: ReplayRenderer = {
    setProxyBoxes: (m) => void calls.proxies.push(m.map((p) => p.name)),
    setProxyBoxesVisible: (v) => void calls.proxiesVisible.push(v),
    addActorMarker(rgb) {
      const actor = { rgb, at: [] as ([number, number, number] | null)[] };
      calls.actors.push(actor);
      return { place: (p) => void actor.at.push(p) };
    },
    setMarkerScale: () => {},
    frameOrbit: (pose) => {
      calls.framed = pose;
    },
    setCamera: (pose, follow) => void calls.camera.push({ pose, follow }),
    setPersistentMarks: (segments) => {
      calls.persistentMarks = segments.length / 3;
    },
    setTrails: (rays) => {
      calls.trails++;
      calls.rays = rays;
    },
    setGlow: (glow) => {
      calls.glow = glow;
    },
    project: () => ({ x: 10, y: 20, visible: true }),
    zoom: () => {},
    loadModel: async () => ({
      meshCount: 3,
      dispose: () => {
        calls.modelDisposed++;
      },
    }),
    start: (loop) => {
      calls.loop = loop;
    },
    dispose: () => {
      calls.disposed = true;
    },
  };
  return { renderer, calls };
}

function callbacks() {
  return {
    onProgress: vi.fn(),
    onDuration: vi.fn(),
    onPlaying: vi.fn(),
    onFollowing: vi.fn(),
    onTimeline: vi.fn(),
    onProxyLabels: vi.fn(),
    onActorLabels: vi.fn(),
    onHighlightedMesh: vi.fn(),
  } satisfies ReplayCallbacks;
}

const ev = (type: string, ts: number, extra: Record<string, unknown> = {}): ReplayEventLike => ({
  type,
  ts,
  ...extra,
});

const EVENTS = [
  ev("camera_sample", 1000, { position: [0, 2, -5], direction: [0, 0, 1] }),
  ev("node_transform", 1100, { nodeId: "npc", position: [3, 0, 0] }),
  ev("pointer_click", 1500, { hitPoint: [0, 0, 2], hitMesh: "Door" }),
  ev("camera_sample", 3000, { position: [0, 2, 0], direction: [0, 0, 1] }),
];

const PROXIES = [
  { name: "Door", aabb: [-1, 0, 1, 1, 2, 3] },
  { name: "npc", aabb: [2, 0, -1, 4, 2, 1] },
] as SceneProxyMesh[];

function setup(isLive = false, events: ReplayEventLike[] = EVENTS) {
  const { renderer, calls } = fakeRenderer();
  const cb = callbacks();
  const canvas = { dataset: {} as Record<string, string> } as unknown as HTMLCanvasElement;
  const hidden = new Set<string>();
  let view: "birdview" | "follow" = "birdview";
  const inputs: ReplaySceneInputs = {
    canvas,
    inputTarget: {} as HTMLElement,
    api: {} as never,
    data: { tracks: extractTracks(events)!, proxyMeshes: PROXIES, sinceTs: 1000 },
    isLive,
    state: {
      hidden: () => hidden,
      view: () => view,
      showLabels: () => true,
      proxyLabelEls: () => [],
      actorLabelEls: () => [],
    },
    callbacks: cb,
  };
  const scene = createReplayScene(renderer, inputs);
  return {
    scene,
    calls,
    cb,
    canvas,
    hidden,
    setView: (v: typeof view) => {
      view = v;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createReplayScene (historical)", () => {
  it("draws the proxy without moving actors and one marker per actor", () => {
    const { calls, cb } = setup();
    expect(calls.proxies.at(-1)).toEqual(["Door"]);
    expect(cb.onProxyLabels).toHaveBeenCalledWith(["Door"]);
    expect(cb.onActorLabels).toHaveBeenCalledWith(["npc"]);
    expect(calls.actors).toHaveLength(1);
    expect(calls.framed).not.toBeNull();
    expect(cb.onDuration).toHaveBeenCalledWith(2000);
    expect(calls.loop).not.toBeNull();
  });

  it("redraws the playhead on seek and publishes the clicks shown", () => {
    const { scene, calls, cb, canvas } = setup();
    expect(canvas.dataset.clickRaysShown).toBe("0");
    scene.seek(600);
    expect(calls.loop!.beforeFrame(0)).toBe(true);
    // Nothing moved since: no redraw.
    expect(calls.loop!.beforeFrame(16)).toBe(false);
    expect(canvas.dataset.clickRaysShown).toBe("1");
    expect(canvas.dataset.clickPulsesShown).toBe("1");
    expect(cb.onHighlightedMesh).toHaveBeenLastCalledWith("Door");
    expect(calls.camera.at(-1)!.pose!.position).toEqual([0, 2, -5]);
    expect(calls.actors[0]!.at.at(-1)).toEqual([3, 0, 0]);
  });

  it("applies the view and filter on invalidate", () => {
    const { scene, calls, hidden, setView } = setup();
    setView("follow");
    hidden.add("camera_sample");
    hidden.add("node_transform");
    scene.invalidate();
    calls.loop!.beforeFrame(0);
    expect(calls.camera.at(-1)).toEqual({ pose: null, follow: true });
    expect(calls.actors[0]!.at.at(-1)).toBeNull();
  });

  it("hides the proxy while a model is loaded and disposes it with the scene", async () => {
    const { scene, calls } = setup();
    await expect(scene.loadModel({} as File)).resolves.toBe(3);
    expect(calls.proxiesVisible).toEqual([false]);
    scene.removeModel();
    expect(calls.proxiesVisible).toEqual([false, true]);
    expect(calls.modelDisposed).toBe(1);
    await scene.loadModel({} as File);
    scene.dispose();
    expect(calls.modelDisposed).toBe(2);
    expect(calls.disposed).toBe(true);
  });
});

describe("createReplayScene (live)", () => {
  it("starts following at the live edge and plays streamed clicks", () => {
    const { scene, calls, cb, canvas } = setup(true);
    expect(cb.onFollowing).toHaveBeenLastCalledWith(true);
    expect(cb.onProgress).toHaveBeenLastCalledWith(2000);
    scene.ingestLive({
      type: "pointer_click",
      ts: 3500,
      sessionId: "s",
      hitPoint: [1, 1, 1],
    } as unknown as LiveEvent);
    // The frame clock advances the playhead while following.
    calls.loop!.beforeFrame(performance.now() + 1000);
    expect(Number(canvas.dataset.clickRaysShown)).toBe(2);
    // A new actor gets a marker on first sight.
    scene.ingestLive({
      type: "node_transform",
      ts: 3600,
      sessionId: "s",
      nodeId: "bird",
      position: [0, 5, 0],
    } as unknown as LiveEvent);
    expect(cb.onActorLabels).toHaveBeenLastCalledWith(["npc", "bird"]);
  });

  it("leaves follow mode on seek and returns on jumpToLive", () => {
    const { scene, cb } = setup(true);
    scene.seek(100);
    expect(cb.onFollowing).toHaveBeenLastCalledWith(false);
    expect(cb.onProgress).toHaveBeenLastCalledWith(100);
    scene.jumpToLive();
    expect(cb.onFollowing).toHaveBeenLastCalledWith(true);
    expect(cb.onProgress).toHaveBeenLastCalledWith(2000);
    scene.dispose();
  });
});

/**
 * The same controller over time: `run` plays animation frames, and `receive` hands
 * over a batch as `liveSession` does, one event at a time.
 */
function play(isLive: boolean, events?: ReplayEventLike[]) {
  vi.useFakeTimers();
  const t = setup(isLive, events);
  const last = <T>(fn: { mock: { lastCall?: T[] } }): T | undefined => fn.mock.lastCall?.[0];
  return {
    ...t,
    run(ms: number) {
      for (let left = ms; left > 0; left -= 10) {
        vi.advanceTimersByTime(10);
        t.calls.loop!.beforeFrame(performance.now());
      }
    },
    receive(...batch: ReplayEventLike[]) {
      for (const e of batch) t.scene.ingestLive({ sessionId: "s", ...e } as LiveEvent);
    },
    get progress() {
      return last<number>(t.cb.onProgress)!;
    },
    get duration() {
      return last<number>(t.cb.onDuration)!;
    },
    get playing() {
      return last<boolean>(t.cb.onPlaying);
    },
    get following() {
      return last<boolean>(t.cb.onFollowing);
    },
    /** How many marks each timeline lane shows. */
    get marks() {
      const lanes = last<TimelineLane[]>(t.cb.onTimeline) ?? [];
      return Object.fromEntries(lanes.map((l) => [l.key, l.marks.length]));
    },
    /** Click rays that have started to play, and the separate pulses they made. */
    get shown() {
      return [Number(t.canvas.dataset.clickRaysShown), Number(t.canvas.dataset.clickPulsesShown)];
    },
  };
}

/** The four events one click emits, in one millisecond. */
const click = (ts: number, mesh = "Door"): ReplayEventLike[] => [
  ev("pointer_down", ts, { hitMesh: mesh }),
  ev("pointer_up", ts, { hitMesh: mesh }),
  ev("pointer_click", ts, { hitMesh: mesh, hitPoint: [0, 0, 2] }),
  ev("mesh_interaction", ts, { mesh, point: [0, 0, 2] }),
];

const camera = (ts: number, x = 0): ReplayEventLike =>
  ev("camera_sample", ts, { position: [x, 2, 0], direction: [0, 0, 1] });

describe("historical playback", () => {
  it("plays, pauses, scrubs and completes, then starts over", () => {
    const t = play(false);
    expect([t.progress, t.duration]).toEqual([0, 2000]);
    t.scene.togglePlay();
    t.run(600);
    expect(t.playing).toBe(true);
    expect(t.progress).toBeGreaterThan(550);
    expect(t.progress).toBeLessThanOrEqual(600);
    t.scene.togglePlay();
    const paused = t.progress;
    t.run(300);
    expect([t.playing, t.progress]).toEqual([false, paused]);

    // Scrubbing pauses.
    t.scene.togglePlay();
    t.scene.seek(1500);
    t.run(300);
    expect([t.playing, t.progress]).toEqual([false, 1500]);

    t.scene.togglePlay();
    t.run(700);
    expect([t.playing, t.progress]).toEqual([false, 2000]);
    t.scene.togglePlay();
    t.run(200);
    expect(t.playing).toBe(true);
    expect(t.progress).toBeLessThanOrEqual(200);
    t.scene.dispose();
  });
});

it("does not get stuck on Pause for a session without a length", () => {
  const t = play(false, [camera(1000)]);
  t.scene.togglePlay();
  t.run(50);
  expect(t.playing).toBe(false);
  t.scene.dispose();
});

describe("live follow", () => {
  it("runs with the clock between batches, and the duration grows with it", () => {
    const t = play(true);
    t.run(3000);
    expect([t.following, t.playing]).toEqual([true, false]);
    expect(t.progress).toBe(5000);
    expect(t.duration).toBeGreaterThan(4700);
    t.receive(camera(5900));
    t.run(1000);
    expect(t.progress).toBe(6000);
    t.scene.dispose();
  });

  it("moves to an event that is ahead of the playhead", () => {
    const t = play(true);
    t.receive(camera(9000, 7));
    t.run(10);
    expect(t.progress).toBeGreaterThanOrEqual(8000);
    expect(t.progress).toBeLessThanOrEqual(8010);
    expect(t.calls.camera.at(-1)!.pose!.position[0]).toBe(7);
    t.scene.dispose();
  });

  it("plays the clicks of a late batch one after the other", () => {
    const t = play(true);
    const before = t.shown;
    t.run(5000); // playhead at 7 s, so these clicks are 3 s old when they arrive
    t.receive(camera(4900), ...click(5000), ...click(5900), camera(6500), ...click(6800));
    t.run(20);
    expect(t.shown).toEqual([before[0]! + 1, before[1]! + 1]);
    expect(t.calls.glow).not.toBeNull();
    t.run(900);
    expect(t.shown).toEqual([before[0]! + 2, before[1]! + 2]);
    t.run(900);
    expect(t.shown).toEqual([before[0]! + 3, before[1]! + 3]);
    expect(t.cb.onHighlightedMesh).toHaveBeenLastCalledWith("Door");
    t.run(TRAIL_MS + 100);
    expect(t.calls.rays).toEqual([]);
    expect(t.cb.onHighlightedMesh).toHaveBeenLastCalledWith(null);
    t.scene.dispose();
  });

  it("draws nothing twice when a reconnection repeats events", () => {
    const t = play(true);
    const batch = [
      camera(3100),
      ...click(3500),
      ev("node_transform", 3600, { nodeId: "npc", position: [4, 0, 0] }),
    ];
    t.run(2000);
    t.receive(...batch);
    t.run(3000);
    const shown = t.shown;
    const marks = t.calls.persistentMarks;
    t.receive(...EVENTS, ...batch, camera(5000));
    t.run(3000);
    expect(t.shown).toEqual(shown);
    t.scene.invalidate();
    t.run(10);
    expect(t.calls.persistentMarks).toBe(marks);
    t.scene.dispose();
  });

  it("keeps a new event in the loaded history's last millisecond", () => {
    // Loaded up to the release; the click itself was still in flight.
    const quad = click(3500);
    const t = play(true, [...EVENTS, ...quad.slice(0, 2)]);
    const before = t.shown[0]!;
    t.receive(...quad);
    t.run(20);
    expect(t.shown[0]).toBe(before + 1);
    t.scene.dispose();
  });

  it("ignores events without a usable timestamp", () => {
    const t = play(true);
    t.receive(
      ev("pointer_click", NaN, { hitPoint: [1, 1, 1] }),
      { type: "pointer_click", ts: "3000", hitPoint: [1, 1, 1] } as unknown as ReplayEventLike,
      { type: "pointer_click", hitPoint: [1, 1, 1] } as unknown as ReplayEventLike,
    );
    t.run(500);
    expect(t.shown[0]).toBe(1);
    expect(t.progress).toBe(2500);
    t.scene.dispose();
  });

  it("stays where the viewer scrubbed to while events arrive", () => {
    const t = play(true);
    t.run(1000);
    t.scene.seek(600);
    expect([t.following, t.playing, t.progress]).toEqual([false, false, 600]);
    t.receive(camera(5000), ...click(5100));
    t.run(1000);
    expect([t.following, t.playing, t.progress]).toEqual([false, false, 600]);
    expect(t.shown).toEqual([1, 1]);
    // The new click is already part of the footprint.
    expect(t.calls.persistentMarks).toBe(3);
    t.scene.dispose();
  });

  it("places a live click at its own time when scrubbing", () => {
    const t = play(true);
    t.run(5000);
    t.receive(...click(5000));
    t.run(100);
    t.scene.seek(3900);
    t.run(10);
    expect(t.shown[0]).toBe(1);
    t.scene.seek(4000);
    t.run(10);
    expect(t.shown[0]).toBe(2);
    t.scene.dispose();
  });

  it("plays on from a scrub, waits at the newest event and never completes", () => {
    const t = play(true);
    t.scene.seek(1500);
    t.scene.togglePlay();
    t.run(400);
    expect([t.following, t.playing]).toEqual([false, true]);
    expect(t.progress).toBe(1900);
    t.run(1000);
    expect([t.following, t.playing, t.progress]).toEqual([false, true, 2000]);
    t.receive(camera(3500));
    t.run(300);
    expect(t.progress).toBe(2300);
    t.scene.togglePlay();
    t.run(300);
    expect([t.playing, t.progress]).toEqual([false, 2300]);
    t.scene.dispose();
  });

  it("leaves follow mode on Play, and goes on playing from there", () => {
    const t = play(true);
    t.run(500);
    t.scene.togglePlay();
    expect([t.following, t.playing]).toEqual([false, true]);
    t.run(500);
    expect(t.progress).toBe(2500); // waits: nothing newer has arrived
    t.receive(camera(4000));
    t.run(200);
    expect(t.progress).toBe(2700);
    t.scene.togglePlay();
    expect([t.following, t.playing]).toEqual([false, false]);
    t.scene.dispose();
  });

  it("returns to the live edge and follows again", () => {
    const t = play(true);
    t.run(1000);
    t.scene.seek(100);
    t.run(500);
    t.scene.jumpToLive();
    expect([t.following, t.playing, t.progress]).toEqual([true, false, 3000]);
    t.run(1000);
    expect(t.progress).toBe(4000);
    t.receive(...click(5000));
    t.run(20);
    expect(t.shown[0]).toBe(2);
    expect(t.calls.glow).not.toBeNull();
    t.scene.dispose();
  });

  it("still plays the last clicks when session_end arrives with them", () => {
    const t = play(true);
    t.run(5000);
    t.receive(...click(5000), ...click(5900), ev("session_end", 6000, { durationMs: 5000 }));
    t.run(20);
    expect(t.shown).toEqual([2, 2]);
    expect(t.calls.glow).not.toBeNull();
    t.run(900);
    expect(t.shown).toEqual([3, 3]);
    expect(t.calls.glow).not.toBeNull();
    t.run(TRAIL_MS + 100);
    expect(t.calls.rays).toEqual([]);
    // Presence says when a session is over, so the panel keeps following until then.
    expect([t.following, t.playing]).toEqual([true, false]);
    expect(t.progress).toBe(7000 + 920 + TRAIL_MS + 100);
    t.scene.dispose();
  });

  it("follows a session whose stored events already hold a session_end", () => {
    const t = play(true, [...EVENTS, ev("session_end", 3500, { durationMs: 2500 })]);
    expect(t.progress).toBe(2500);
    t.run(500);
    expect([t.following, t.progress]).toEqual([true, 3000]);
    t.receive(camera(5000));
    t.run(10);
    expect(t.following).toBe(true);
    t.scene.dispose();
  });

  it("shows new events on the timeline", () => {
    const t = play(true);
    expect(t.marks).toEqual({ interaction: 1, actors: 1, camera: 2 });
    t.run(1000);
    t.receive(...click(3500));
    t.run(1000);
    t.receive(camera(4500), ev("session_end", 4600, { durationMs: 3600 }));
    t.run(1000);
    t.receive(camera(5900));
    t.run(1000);
    expect(t.marks).toEqual({ interaction: 2, actors: 1, camera: 4, pointer: 1, lifecycle: 1 });
    t.scene.dispose();
  });

  it("adds an event that arrives after newer ones in its place, and plays its click", () => {
    const t = play(true);
    t.run(5000); // playhead at 7 s
    t.receive(camera(5000, 5), camera(6500, 6));
    t.run(10);
    // The batch before that one took longer.
    t.receive(
      camera(4000, 4),
      ...click(4200),
      ev("node_transform", 1050, { nodeId: "npc", position: [1, 0, 0] }),
    );
    t.run(20);
    expect(t.shown).toEqual([2, 2]);
    expect(t.calls.glow).not.toBeNull();
    // Its ray starts at the camera of its own time.
    expect(t.calls.rays.at(-1)!.a).toEqual([4, 2, 0]);
    // The camera didn't jump back, and every sample is found when scrubbing.
    const cameraX = () => t.calls.camera.at(-1)!.pose!.position[0];
    expect(cameraX()).toBe(6);
    for (const [ms, x] of [
      [3100, 4],
      [4100, 5],
      [5600, 6],
    ] as const) {
      t.scene.seek(ms);
      t.run(10);
      expect(cameraX()).toBe(x);
    }
    t.scene.seek(60);
    t.run(10);
    expect(t.calls.actors[0]!.at.at(-1)![0]).toBeCloseTo(1.4);
    t.scene.dispose();
  });

  it("redraws a paused frame when an event from before it arrives", () => {
    const t = play(true);
    t.run(5000);
    t.receive(camera(6000, 6));
    t.scene.seek(4000);
    t.run(10);
    expect(t.calls.loop!.beforeFrame(performance.now())).toBe(false);
    t.receive(camera(4500, 4));
    expect(t.calls.loop!.beforeFrame(performance.now())).toBe(true);
    expect(t.calls.camera.at(-1)!.pose!.position[0]).toBe(4);
    t.scene.dispose();
  });

  it("returns to the newest event, not to where follow mode was left", () => {
    const t = play(true);
    t.run(1000);
    t.scene.seek(100);
    t.receive(camera(9000));
    t.run(5000);
    t.scene.jumpToLive();
    expect([t.following, t.progress]).toEqual([true, 8000]);
    t.scene.dispose();
  });

  it("keeps the duration in step with the timeline while reviewing", () => {
    const t = play(true);
    t.scene.seek(100);
    t.receive(camera(9000), camera(9500), camera(10000));
    t.run(300);
    // Every event of the batch is marked, on a scale that the scrubber shares.
    expect(t.duration).toBe(9000);
    expect(t.marks.camera).toBe(5);
    const lanes = t.cb.onTimeline.mock.lastCall![0] as TimelineLane[];
    expect(lanes.find((l) => l.key === "camera")!.marks.at(-1)).toBe(1);
    t.scene.dispose();
  });

  it("counts the time in a hidden tab once", () => {
    const t = play(true);
    // No animation frames for a minute, but batches keep arriving.
    for (let i = 1; i <= 12; i++) {
      vi.advanceTimersByTime(5000);
      t.receive(camera(3000 + i * 5000));
    }
    t.run(10);
    expect(t.progress).toBe(62_010);
    t.scene.dispose();
  });

  it("does nothing after dispose", () => {
    const t = play(true);
    t.scene.dispose();
    const calls = t.cb.onProgress.mock.calls.length;
    t.receive(...click(5000));
    vi.advanceTimersByTime(5000);
    expect(t.cb.onProgress.mock.calls.length).toBe(calls);
  });
});
