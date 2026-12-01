import { afterEach, describe, expect, it, vi } from "vitest";

import type { SceneProxyMesh } from "../../../../api";
import type { LiveEvent } from "../../../../live";
import { createReplayScene } from "../controller";
import { extractTracks, type CameraPose, type ReplayEventLike } from "../model";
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
    setPersistentMarks: () => {},
    setTrails: () => {
      calls.trails++;
    },
    setGlow: () => {},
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

function setup(isLive = false) {
  const { renderer, calls } = fakeRenderer();
  const cb = callbacks();
  const canvas = { dataset: {} as Record<string, string> } as unknown as HTMLCanvasElement;
  const hidden = new Set<string>();
  let view: "birdview" | "follow" = "birdview";
  const inputs: ReplaySceneInputs = {
    canvas,
    inputTarget: {} as HTMLElement,
    api: {} as never,
    data: { tracks: extractTracks(EVENTS)!, proxyMeshes: PROXIES, sinceTs: 1000 },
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
