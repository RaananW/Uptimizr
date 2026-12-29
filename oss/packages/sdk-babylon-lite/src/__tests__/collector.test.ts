import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Camera, SceneContext } from "@babylonjs/lite";
import type { AnyEvent } from "@uptimizr/schema";
import type {
  AggregatorConfig,
  Collector,
  CollectorContext,
  EventInput,
  Snapshot,
} from "@uptimizr/sdk-core";
import { createAggregator, UptimizrClient } from "@uptimizr/sdk-core";
import { liteCollector, type LiteActorNode } from "../collector.js";
import { createScenePicker, type LitePickHit, type LitePickProbe } from "../picker.js";

vi.mock("../picker.js");

/** Drain a few microtask turns so async pick → emit chains settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

/** A stub host canvas that records DOM listeners and can dispatch events. */
function makeCanvas() {
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  return {
    listeners,
    addEventListener(type: string, h: (e: unknown) => void) {
      (listeners[type] ??= []).push(h);
    },
    removeEventListener(type: string, h: (e: unknown) => void) {
      listeners[type] = (listeners[type] ?? []).filter((cb) => cb !== h);
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    dispatch(type: string, ev: unknown) {
      for (const cb of [...(listeners[type] ?? [])]) cb(ev);
    },
    count(type: string) {
      return (listeners[type] ?? []).length;
    },
  };
}

interface CameraConfig {
  /** World matrix translation [12,13,14]. */
  pos?: [number, number, number];
  /** World +Z basis [8,9,10] (forward). */
  forward?: [number, number, number];
  fov?: number;
  /** ArcRotate-only fields. */
  alpha?: number;
  target?: [number, number, number];
}

/** A stub Lite camera exposing a 16-length world matrix + optional arc fields. */
function makeCamera(cfg: CameraConfig = {}): Camera {
  const pos = cfg.pos ?? [0, 0, 0];
  const fwd = cfg.forward ?? [0, 0, 1];
  const wm = new Array<number>(16).fill(0);
  wm[8] = fwd[0];
  wm[9] = fwd[1];
  wm[10] = fwd[2];
  wm[12] = pos[0];
  wm[13] = pos[1];
  wm[14] = pos[2];
  wm[15] = 1;
  const cam: Record<string, unknown> = { worldMatrix: wm, fov: cfg.fov };
  if (cfg.alpha !== undefined) cam.alpha = cfg.alpha;
  if (cfg.target) cam.target = { x: cfg.target[0], y: cfg.target[1], z: cfg.target[2] };
  return cam as unknown as Camera;
}

const emptyScene = { meshes: [] } as unknown as SceneContext;

/** A stub picker that always resolves to a fixed hit. */
function makePicker(hit?: { point?: [number, number, number]; mesh?: string }): LitePickProbe {
  return {
    pick: vi.fn(async () => (hit ? { point: hit.point, mesh: hit.mesh } : undefined)),
    dispose: vi.fn(),
  };
}

function makeCtx(now = { value: 1000 }) {
  const events: EventInput[] = [];
  const ctx = {
    config: {} as never,
    sessionId: "s1",
    emit: (e: EventInput) => events.push(e),
    track: () => {},
    trackInput: () => {},
    reportCapabilityChange: () => {},
    setScene: () => {},
    setPositionProvider: () => {},
    createAggregation: (config: AggregatorConfig) => {
      // Mirror production: snapshots flow through a real main-thread aggregator
      // whose finalized events land in the same `events` sink, so the existing
      // event-shape assertions exercise the snapshot → aggregator → emit path.
      const aggregator = createAggregator({ ...config, emit: (e) => events.push(e) });
      return (s: Snapshot) => aggregator.ingest(s);
    },
    now: () => now.value,
  } satisfies CollectorContext;
  return { ctx, events, now };
}

describe("liteCollector — camera", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("extracts position [12,13,14] and forward [8,9,10] from the world matrix", () => {
    const camera = makeCamera({ pos: [1, 2, 3], forward: [0, 0, 1], fov: 0.8 });
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera,
      canvas: makeCanvas() as unknown as HTMLCanvasElement,
      capture: {
        camera: true,
        perf: false,
        pointerMove: false,
        clicks: false,
        buttons: false,
        meshPicks: false,
      },
    }).start(ctx)!;

    // Lite is left-handed → canonical is identity.
    const sample = events.find((e) => e.type === "camera_sample");
    expect(sample).toMatchObject({ position: [1, 2, 3], direction: [0, 0, 1], fov: 0.8 });
    handle.stop();
  });

  it("emits a look-at target for an ArcRotate camera", () => {
    const camera = makeCamera({ pos: [0, 0, 0], alpha: 1.5, target: [5, 0, -2] });
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera,
      canvas: makeCanvas() as unknown as HTMLCanvasElement,
      capture: {
        camera: true,
        perf: false,
        pointerMove: false,
        clicks: false,
        buttons: false,
        meshPicks: false,
      },
    }).start(ctx)!;

    const sample = events.find((e) => e.type === "camera_sample");
    expect(sample).toMatchObject({ target: [5, 0, -2] });
    handle.stop();
  });

  it.each([
    [{ width: 1600, height: 900 }, undefined, 16 / 9],
    // The left half of the canvas.
    [{ width: 1600, height: 800 }, { x: 0, y: 0, width: 0.5, height: 1 }, 1],
    [{ width: 1600, height: 0 }, undefined, undefined],
    [{ width: 0, height: 0 }, undefined, undefined],
  ])("records the aspect ratio of the view: %o, viewport %o", (size, viewport, aspect) => {
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: Object.assign(makeCamera({ fov: 0.8 }), { viewport }),
      canvas: Object.assign(makeCanvas(), size) as unknown as HTMLCanvasElement,
      capture: { perf: false, meshPicks: false },
    }).start(ctx)!;

    const sample = events.find((e) => e.type === "camera_sample") as { aspect?: number };
    expect(sample.aspect).toBe(aspect);
    expect("aspect" in sample).toBe(aspect !== undefined);
    handle.stop();
  });
});

describe("liteCollector — gaze", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const gazeCapture = {
    camera: true,
    perf: false,
    pointerMove: false,
    clicks: false,
    buttons: false,
    meshPicks: false,
  };

  it("attaches a cached center-pixel hit to a later camera_sample (ADR 0030)", async () => {
    // Lite picks asynchronously, so the hit rides the NEXT emitted sample.
    const picker = makePicker({ point: [4, 5, 6], mesh: "Wall" });
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera({ pos: [0, 0, 0] }),
      canvas: makeCanvas() as unknown as HTMLCanvasElement,
      sampleCameraMs: 1000,
      suppressIdleSamples: false,
      capture: { ...gazeCapture, gaze: true },
      picker,
    }).start(ctx)!;

    await flush(); // let the primed center-pixel pick resolve
    vi.advanceTimersByTime(1000); // next camera sample carries the cached hit

    // Lite is left-handed → canonical is identity.
    const withGaze = events.filter((e) => e.type === "camera_sample").find((e) => "hitPoint" in e);
    expect(withGaze).toMatchObject({ hitPoint: [4, 5, 6], hitMesh: "Wall" });
    handle.stop();
  });

  it("never picks and omits gaze fields when gaze capture is disabled", async () => {
    const picker = makePicker({ point: [4, 5, 6], mesh: "Wall" });
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera({ pos: [0, 0, 0] }),
      canvas: makeCanvas() as unknown as HTMLCanvasElement,
      sampleCameraMs: 1000,
      suppressIdleSamples: false,
      capture: { ...gazeCapture, gaze: false },
      picker,
    }).start(ctx)!;

    await flush();
    vi.advanceTimersByTime(1000);

    const withGaze = events.filter((e) => e.type === "camera_sample").find((e) => "hitPoint" in e);
    expect(withGaze).toBeUndefined();
    expect(picker.pick).not.toHaveBeenCalled();
    handle.stop();
  });

  it("starts, and warns once, with a picker that throws right away", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ctx, events } = makeCtx();
    const picker: LitePickProbe = {
      pick: vi.fn(() => {
        throw new Error("no picker");
      }),
      dispose: vi.fn(),
    };
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: makeCanvas() as unknown as HTMLCanvasElement,
      picker,
      capture: { ...gazeCapture, gaze: true },
      sampleCameraMs: 1000,
      suppressIdleSamples: false,
    }).start(ctx)!;
    await vi.advanceTimersByTimeAsync(3000);
    handle.stop();

    const samples = events.filter((e) => e.type === "camera_sample");
    expect(samples.length).toBeGreaterThan(1);
    expect(samples.at(-1)).not.toHaveProperty("hitPoint");
    expect(vi.mocked(picker.pick).mock.calls.length).toBeGreaterThan(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("leaves gaze fields unset on a center-pixel miss", async () => {
    const picker = makePicker(); // resolves to undefined (no hit)
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera({ pos: [0, 0, 0] }),
      canvas: makeCanvas() as unknown as HTMLCanvasElement,
      sampleCameraMs: 1000,
      suppressIdleSamples: false,
      capture: { ...gazeCapture, gaze: true },
      picker,
    }).start(ctx)!;

    await flush();
    vi.advanceTimersByTime(1000);

    const withGaze = events.filter((e) => e.type === "camera_sample").find((e) => "hitPoint" in e);
    expect(withGaze).toBeUndefined();
    expect(picker.pick).toHaveBeenCalled();
    handle.stop();
  });
});

describe("liteCollector — perf", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("derives FPS from the injected frame hook's deltaMs", () => {
    let frameCb: ((deltaMs: number) => void) | undefined;
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: makeCanvas() as unknown as HTMLCanvasElement,
      samplePerfMs: 1000,
      frameHook: (_scene, cb) => {
        frameCb = cb;
      },
      capture: {
        camera: false,
        perf: true,
        pointerMove: false,
        clicks: false,
        buttons: false,
        meshPicks: false,
      },
    }).start(ctx)!;

    // Drive a few 20ms frames (≈50fps) then let the perf timer fire.
    for (let i = 0; i < 5; i++) frameCb?.(20);
    vi.advanceTimersByTime(1000);

    const perf = events.find((e) => e.type === "frame_perf") as { fps: number } | undefined;
    expect(perf).toBeDefined();
    expect(perf!.fps).toBeGreaterThan(40);
    expect(perf!.fps).toBeLessThan(60);
    handle.stop();
  });
});

describe("liteCollector — pointer/picking", () => {
  it.each([
    ["Lite's own picker", false, [100, 50]],
    ["a picker of the host's own", true, [200, 100]],
  ])("pickPixelRatio with %s", async (_, own, expected) => {
    const canvas = makeCanvas();
    const picker = makePicker();
    vi.mocked(createScenePicker).mockReturnValue(picker);
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvas as unknown as HTMLCanvasElement,
      ...(own ? { picker } : {}),
      pickPixelRatio: 2,
      capture: { camera: false, perf: false, pointerMove: false },
    }).start(makeCtx().ctx)!;
    canvas.dispatch("click", { clientX: 100, clientY: 50, button: 0, pointerType: "mouse" });
    await flush();
    expect(picker.pick).toHaveBeenCalledWith(...expected);
    handle.stop();
  });

  it("emits pointer_click and mesh_interaction from a stub pick", async () => {
    const canvas = makeCanvas();
    const picker = makePicker({ point: [2, 0, -1], mesh: "box-3" });
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvas as unknown as HTMLCanvasElement,
      picker,
      capture: {
        camera: false,
        perf: false,
        pointerMove: false,
        clicks: true,
        buttons: false,
        meshPicks: true,
      },
    }).start(ctx)!;

    canvas.dispatch("click", { clientX: 400, clientY: 300, button: 0, pointerType: "mouse" });
    await flush();

    const click = events.find((e) => e.type === "pointer_click");
    const pick = events.find((e) => e.type === "mesh_interaction");
    // Screen is normalized top-left; 400/800, 300/600 = center.
    expect(click).toMatchObject({
      screen: [0.5, 0.5],
      hitPoint: [2, 0, -1],
      hitMesh: "box-3",
      button: 0,
      source: "mouse",
    });
    expect(pick).toMatchObject({ mesh: "box-3", kind: "pick", point: [2, 0, -1] });
    handle.stop();
  });

  it("does not record a click (or a pick) for a release that ended a camera drag", async () => {
    const canvas = makeCanvas();
    const picker = makePicker({ point: [2, 0, -1], mesh: "box-3" });
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvas as unknown as HTMLCanvasElement,
      picker,
      capture: { camera: false, perf: false, pointerMove: false, clicks: true, meshPicks: true },
    }).start(ctx)!;
    const clicks = () =>
      events.filter((e) => e.type === "pointer_click" || e.type === "mesh_interaction");

    // An orbit drag: pressed, moved 200px, released. The DOM still fires click.
    canvas.dispatch("pointerdown", { clientX: 400, clientY: 300, button: 0 });
    canvas.dispatch("click", { clientX: 600, clientY: 300, button: 0 });
    await flush();
    expect(clicks()).toHaveLength(0);

    // A press with a few pixels of jitter is still a click.
    canvas.dispatch("pointerdown", { clientX: 400, clientY: 300, button: 0 });
    canvas.dispatch("click", { clientX: 404, clientY: 303, button: 0 });
    await flush();
    expect(clicks().map((e) => e.type)).toEqual(["pointer_click", "mesh_interaction"]);
    handle.stop();
  });

  it("disposes a connector-owned picker and detaches listeners on stop", () => {
    const canvas = makeCanvas();
    const picker = makePicker();
    const { ctx } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvas as unknown as HTMLCanvasElement,
      picker,
      capture: {
        camera: false,
        perf: false,
        pointerMove: true,
        clicks: true,
        buttons: true,
        meshPicks: true,
      },
    }).start(ctx)!;

    expect(canvas.count("click")).toBe(1);
    handle.stop();
    expect(canvas.count("click")).toBe(0);
    // A caller-supplied picker is the caller's to dispose — the connector must not.
    expect(picker.dispose).not.toHaveBeenCalled();
  });
});

describe("liteCollector — camera_gesture (ADR 0025)", () => {
  it("emits an orbit gesture when the view turns between pointer down and up", () => {
    const canvas = makeCanvas();
    // ArcRotate-style camera: explicit pivot (target) + alpha.
    const camera = makeCamera({
      pos: [0, 0, -10],
      forward: [0, 0, 1],
      alpha: 1.5,
      target: [0, 0, 0],
    });
    const wm = (camera as unknown as { worldMatrix: number[] }).worldMatrix;
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = liteCollector({
      scene: emptyScene,
      camera,
      canvas: canvas as unknown as HTMLCanvasElement,
      capture: {
        camera: false,
        perf: false,
        pointerMove: false,
        clicks: false,
        buttons: false,
        meshPicks: false,
      },
    }).start(ctx)!;

    canvas.dispatch("pointerdown", { clientX: 400, clientY: 300, button: 0, pointerType: "mouse" });
    // Turn the forward ~45° around the pivot.
    wm[8] = Math.SQRT1_2;
    wm[10] = Math.SQRT1_2;
    now.value = 1400;
    canvas.dispatch("pointerup", { clientX: 500, clientY: 300, button: 0, pointerType: "mouse" });

    const gesture = events.find((e) => e.type === "camera_gesture");
    expect(gesture).toMatchObject({
      type: "camera_gesture",
      kind: "orbit",
      durationMs: 400,
      source: "mouse",
    });
    expect((gesture as { orbitDeg: number }).orbitDeg).toBeGreaterThan(40);
    expect(gesture).not.toHaveProperty("mesh");
    handle.stop();
  });

  it("emits a dolly gesture for a wheel burst that changes the orbit radius (ADR 0060)", () => {
    vi.useFakeTimers();
    try {
      const canvas = makeCanvas();
      const camera = makeCamera({
        pos: [0, 0, -10],
        forward: [0, 0, 1],
        alpha: 1.5,
        target: [0, 0, 0],
      });
      const wm = (camera as unknown as { worldMatrix: number[] }).worldMatrix;
      const now = { value: 1000 };
      const { ctx, events } = makeCtx(now);
      const handle = liteCollector({
        scene: emptyScene,
        camera,
        canvas: canvas as unknown as HTMLCanvasElement,
        capture: {
          camera: false,
          perf: false,
          pointerMove: false,
          clicks: false,
          buttons: false,
          meshPicks: false,
        },
      }).start(ctx)!;
      expect(canvas.count("wheel")).toBe(1);

      canvas.dispatch("wheel", { deltaY: -100 });
      wm[14] = -5; // the radius halves: 10 → 5
      expect(events.some((e) => e.type === "camera_gesture")).toBe(false);
      vi.advanceTimersByTime(200);

      const gesture = events.find((e) => e.type === "camera_gesture");
      expect(gesture).toMatchObject({ type: "camera_gesture", kind: "dolly", durationMs: 0 });
      expect((gesture as { zoomRatio: number }).zoomRatio).toBeCloseTo(2, 5);
      handle.stop();
      expect(canvas.count("wheel")).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not emit a camera_gesture when the camera holds still", () => {
    const canvas = makeCanvas();
    const camera = makeCamera({
      pos: [0, 0, -10],
      forward: [0, 0, 1],
      alpha: 1.5,
      target: [0, 0, 0],
    });
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera,
      canvas: canvas as unknown as HTMLCanvasElement,
      capture: {
        camera: false,
        perf: false,
        pointerMove: false,
        clicks: false,
        buttons: false,
        meshPicks: false,
      },
    }).start(ctx)!;

    canvas.dispatch("pointerdown", { clientX: 400, clientY: 300, button: 0, pointerType: "mouse" });
    canvas.dispatch("pointerup", { clientX: 400, clientY: 300, button: 0, pointerType: "mouse" });

    expect(events.some((e) => e.type === "camera_gesture")).toBe(false);
    handle.stop();
  });

  it("does not attach gesture listeners when cameraGesture is disabled", () => {
    const canvas = makeCanvas();
    const { ctx } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvas as unknown as HTMLCanvasElement,
      capture: {
        camera: false,
        perf: false,
        pointerMove: false,
        clicks: false,
        buttons: false,
        meshPicks: false,
        cameraGesture: false,
      },
    }).start(ctx)!;

    expect(canvas.count("pointerdown")).toBe(0);
    expect(canvas.count("pointerup")).toBe(0);
    handle.stop();
  });
});

describe("liteCollector — scene actors / node_transform (ADR 0027 Tier 1)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A column-major world matrix with identity rotation, given translation + scale. */
  function makeNode(
    pos: [number, number, number] = [1, 2, 3],
    scale: [number, number, number] = [1, 1, 1],
    over: Record<string, unknown> = {},
  ) {
    const wm = new Array<number>(16).fill(0);
    wm[0] = scale[0];
    wm[5] = scale[1];
    wm[10] = scale[2];
    wm[12] = pos[0];
    wm[13] = pos[1];
    wm[14] = pos[2];
    wm[15] = 1;
    return { worldMatrix: wm, ...over } as unknown as LiteActorNode;
  }

  const canvasOpt = () => makeCanvas() as unknown as HTMLCanvasElement;
  const baseCapture = {
    camera: false,
    perf: false,
    pointerMove: false,
    clicks: false,
    buttons: false,
    meshPicks: false,
    cameraGesture: false,
  };

  it("emits a node_transform with the world transform (Lite is canonical, no convert)", () => {
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvasOpt(),
      capture: baseCapture,
      actors: { lift: makeNode([1, 2, 3]) },
      sampling: { nodes: { lift: 10 } },
    }).start(ctx)!;

    const nt = events.find((e) => e.type === "node_transform");
    expect(nt).toMatchObject({
      type: "node_transform",
      nodeId: "lift",
      position: [1, 2, 3],
      rotation: [0, 0, 0, 1],
    });
    expect((nt as Record<string, unknown>).scale).toBeUndefined();
    handle.stop();
  });

  it("includes non-identity scale", () => {
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvasOpt(),
      capture: baseCapture,
      actors: { lift: makeNode([0, 0, 0], [2, 3, 4]) },
      sampling: { nodes: { lift: 10 } },
    }).start(ctx)!;

    expect(events.find((e) => e.type === "node_transform")).toMatchObject({
      scale: [2, 3, 4],
    });
    handle.stop();
  });

  it("does not capture an actor without a sampling.nodes rate (default OFF)", () => {
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvasOpt(),
      capture: baseCapture,
      actors: { lift: makeNode() },
    }).start(ctx)!;

    vi.advanceTimersByTime(5000);
    expect(events.some((e) => e.type === "node_transform")).toBe(false);
    handle.stop();
  });

  it("warns and ignores a sampling.nodes id with no matching actor", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvasOpt(),
      capture: baseCapture,
      sampling: { nodes: { ghost: 10 } },
    }).start(ctx)!;

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ghost"));
    expect(events.some((e) => e.type === "node_transform")).toBe(false);
    handle.stop();
    warn.mockRestore();
  });

  it("resolves a string actor via scene.meshes[].name", () => {
    const scene = {
      meshes: [{ name: "Patrol", ...makeNode([5, 0, 7]) }],
    } as unknown as SceneContext;
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene,
      camera: makeCamera(),
      canvas: canvasOpt(),
      capture: baseCapture,
      actors: { guard: "Patrol" },
      sampling: { nodes: { guard: 10 } },
    }).start(ctx)!;

    expect(events.find((e) => e.type === "node_transform")).toMatchObject({
      nodeId: "guard",
      position: [5, 0, 7],
    });
    handle.stop();
  });

  it("refuses to capture a node that is a camera (events live once)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cam = makeNode([0, 0, 0], [1, 1, 1], { fov: 0.8 });
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvasOpt(),
      capture: baseCapture,
      actors: { cam },
      sampling: { nodes: { cam: 10 } },
    }).start(ctx)!;

    expect(events.some((e) => e.type === "node_transform")).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("camera"));
    handle.stop();
    warn.mockRestore();
  });

  it("suppresses idle samples when the transform is unchanged", () => {
    const wm = new Array<number>(16).fill(0);
    wm[0] = 1;
    wm[5] = 1;
    wm[10] = 1;
    wm[12] = 1;
    wm[13] = 2;
    wm[14] = 3;
    wm[15] = 1;
    const node = { worldMatrix: wm } as unknown as LiteActorNode;
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvasOpt(),
      capture: baseCapture,
      actors: { lift: node },
      sampling: { nodes: { lift: 10 } }, // 100 ms interval
    }).start(ctx)!;

    expect(events.filter((e) => e.type === "node_transform")).toHaveLength(1);
    vi.advanceTimersByTime(300);
    expect(events.filter((e) => e.type === "node_transform")).toHaveLength(1);

    wm[14] = 9;
    vi.advanceTimersByTime(100);
    expect(events.filter((e) => e.type === "node_transform")).toHaveLength(2);
    handle.stop();
  });

  it("starts and keeps every channel running when a resolver throws", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failed = new Error("not loaded yet");
    let throws = true;
    let frame: ((deltaMs: number) => void) | undefined;
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvasOpt(),
      capture: { ...baseCapture, camera: true },
      suppressIdleSamples: false,
      frameHook: (_scene, cb) => {
        frame = cb;
        return () => {};
      },
      actors: {
        lift: () => {
          if (throws) throw failed;
          return makeNode();
        },
      },
      sampling: { camera: "frame", nodes: { lift: "frame" } },
    }).start(ctx)!;
    const ofType = (type: string) => events.filter((e) => e.type === type);

    frame!(16);
    expect(ofType("node_transform")).toEqual([]);
    throws = false;
    frame!(16);
    expect(ofType("node_transform")).toMatchObject([{ nodeId: "lift", position: [1, 2, 3] }]);
    throws = true;
    frame!(16);
    expect(ofType("camera_sample")).toHaveLength(4); // the start and three frames
    expect(warn.mock.calls).toEqual([
      [expect.stringMatching(/^\[uptimizr\] resolving actor "%s" failed/), "lift", failed],
    ]);
    handle.stop();
    warn.mockRestore();
  });
});

describe("liteCollector — mesh_visibility (#37)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const offCapture = {
    camera: false,
    perf: false,
    pointerMove: false,
    clicks: false,
    buttons: false,
    meshPicks: false,
    cameraGesture: false,
  };

  /** A scene whose meshes carry loader-style world bounds (boundMin/boundMax). */
  function visScene(
    meshes: Array<{
      name: string;
      visible?: boolean;
      boundMin?: [number, number, number];
      boundMax?: [number, number, number];
    }>,
  ): SceneContext {
    return { meshes } as unknown as SceneContext;
  }

  it("does not capture mesh_visibility by default (opt-in, ADR 0003)", () => {
    const scene = visScene([{ name: "front", boundMin: [-1, -1, 4], boundMax: [1, 1, 6] }]);
    let frameCb: ((deltaMs: number) => void) | undefined;
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = liteCollector({
      scene,
      camera: makeCamera({ pos: [0, 0, 0], forward: [0, 0, 1], fov: 0.8 }),
      canvas: makeCanvas() as unknown as HTMLCanvasElement,
      frameHook: (_s, cb) => {
        frameCb = cb;
      },
      capture: offCapture,
    }).start(ctx)!;

    now.value = 1100;
    frameCb?.(100);
    vi.advanceTimersByTime(5000);
    expect(events.some((e) => e.type === "mesh_visibility")).toBe(false);
    handle.stop();
  });

  it("accumulates on-screen + centered time and flushes one summary per window (#37)", () => {
    const scene = visScene([
      { name: "front", boundMin: [-1, -1, 4], boundMax: [1, 1, 6] },
      // Behind the camera (left-handed forward +Z): excluded by the frustum test.
      { name: "behind", boundMin: [-1, -1, -6], boundMax: [1, 1, -4] },
    ]);
    let frameCb: ((deltaMs: number) => void) | undefined;
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = liteCollector({
      scene,
      camera: makeCamera({ pos: [0, 0, 0], forward: [0, 0, 1], fov: 0.8 }),
      canvas: makeCanvas() as unknown as HTMLCanvasElement,
      frameHook: (_s, cb) => {
        frameCb = cb;
      },
      capture: { ...offCapture, meshVisibility: true },
      meshVisibility: { windowMs: 5000 },
    }).start(ctx)!;

    now.value = 1100;
    frameCb?.(100);
    now.value = 1200;
    frameCb?.(100);
    vi.advanceTimersByTime(5000);

    const vis = events.filter((e) => e.type === "mesh_visibility");
    expect(vis).toHaveLength(1);
    expect(vis[0]).toMatchObject({ type: "mesh_visibility", mesh: "front", visibleMs: 200 });
    // Dead-centre object → fully centered; some screen coverage measured.
    expect((vis[0] as { centeredMs?: number }).centeredMs).toBe(200);
    expect((vis[0] as { maxScreenFraction?: number }).maxScreenFraction).toBeGreaterThan(0);
    handle.stop();
  });

  it("includes the world AABB when boundingBox is enabled (Lite left-handed, no Z flip) (#37)", () => {
    const scene = visScene([{ name: "front", boundMin: [-1, -1, 4], boundMax: [1, 1, 6] }]);
    let frameCb: ((deltaMs: number) => void) | undefined;
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = liteCollector({
      scene,
      camera: makeCamera({ pos: [0, 0, 0], forward: [0, 0, 1], fov: 0.8 }),
      canvas: makeCanvas() as unknown as HTMLCanvasElement,
      frameHook: (_s, cb) => {
        frameCb = cb;
      },
      capture: { ...offCapture, meshVisibility: true },
      meshVisibility: { windowMs: 5000, boundingBox: true },
    }).start(ctx)!;

    now.value = 1100;
    frameCb?.(100);
    vi.advanceTimersByTime(5000);

    const vis = events.filter((e) => e.type === "mesh_visibility");
    expect(vis).toHaveLength(1);
    // World-space AABB straight from boundMin/boundMax — no Z negation.
    expect((vis[0] as { bounds?: number[] }).bounds).toEqual([-1, -1, 4, 1, 1, 6]);
    handle.stop();
  });

  it("flushes an in-progress window on stop (#37)", () => {
    const scene = visScene([{ name: "front", boundMin: [-1, -1, 4], boundMax: [1, 1, 6] }]);
    let frameCb: ((deltaMs: number) => void) | undefined;
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = liteCollector({
      scene,
      camera: makeCamera({ pos: [0, 0, 0], forward: [0, 0, 1], fov: 0.8 }),
      canvas: makeCanvas() as unknown as HTMLCanvasElement,
      frameHook: (_s, cb) => {
        frameCb = cb;
      },
      capture: { ...offCapture, meshVisibility: true },
      meshVisibility: { windowMs: 60_000 },
    }).start(ctx)!;

    now.value = 1100;
    frameCb?.(100);
    // No window timer has fired yet — stop() must emit the trailing summary.
    handle.stop();
    const vis = events.filter((e) => e.type === "mesh_visibility");
    expect(vis).toHaveLength(1);
    expect(vis[0]).toMatchObject({ mesh: "front", visibleMs: 100 });
  });
});

describe("liteCollector — hover_dwell (#48)", () => {
  const offCapture = {
    camera: false,
    perf: false,
    pointerMove: false,
    clicks: false,
    buttons: false,
    meshPicks: false,
    cameraGesture: false,
  };

  /** A mutable async picker — the hit can change between pointer events. */
  function mutablePicker(initial?: string): LitePickProbe & { set(mesh?: string): void } {
    let mesh = initial;
    return {
      pick: vi.fn(async () =>
        mesh ? { point: [0, 0, 0] as [number, number, number], mesh } : undefined,
      ),
      dispose: vi.fn(),
      set(next?: string) {
        mesh = next;
      },
    };
  }

  it("emits a hover_dwell summary when the pointer lingers then moves away (#48)", async () => {
    const canvas = makeCanvas();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const picker = mutablePicker("Cube");
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvas as unknown as HTMLCanvasElement,
      picker,
      pointerMoveThrottleMs: 0,
      capture: { ...offCapture, hoverDwell: true },
      hoverDwell: { minDwellMs: 500 },
    }).start(ctx)!;

    canvas.dispatch("pointermove", { clientX: 400, clientY: 300, pointerType: "mouse" });
    await flush();
    now.value = 1800;
    picker.set("Sphere");
    canvas.dispatch("pointermove", { clientX: 400, clientY: 300, pointerType: "mouse" });
    await flush();

    const hovers = events.filter((e) => e.type === "hover_dwell");
    expect(hovers).toHaveLength(1);
    expect(hovers[0]).toMatchObject({
      type: "hover_dwell",
      mesh: "Cube",
      dwellMs: 800,
      source: "mouse",
    });
    handle.stop();
  });

  it("suppresses hover_dwell when the lingered object is clicked (#48)", async () => {
    const canvas = makeCanvas();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const picker = mutablePicker("Cube");
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvas as unknown as HTMLCanvasElement,
      picker,
      pointerMoveThrottleMs: 0,
      capture: { ...offCapture, hoverDwell: true },
      hoverDwell: { minDwellMs: 500 },
    }).start(ctx)!;

    canvas.dispatch("pointermove", { clientX: 400, clientY: 300, pointerType: "mouse" });
    await flush();
    now.value = 1800;
    // A click on the hovered object is deliberate engagement, not hesitation.
    canvas.dispatch("click", { clientX: 400, clientY: 300, button: 0, pointerType: "mouse" });
    await flush();
    now.value = 2000;
    picker.set(undefined);
    canvas.dispatch("pointermove", { clientX: 400, clientY: 300, pointerType: "mouse" });
    await flush();

    expect(events.some((e) => e.type === "hover_dwell")).toBe(false);
    handle.stop();
  });

  it("drops hover episodes shorter than minDwellMs (#48)", async () => {
    const canvas = makeCanvas();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const picker = mutablePicker("Cube");
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvas as unknown as HTMLCanvasElement,
      picker,
      pointerMoveThrottleMs: 0,
      capture: { ...offCapture, hoverDwell: true },
      hoverDwell: { minDwellMs: 500 },
    }).start(ctx)!;

    canvas.dispatch("pointermove", { clientX: 400, clientY: 300, pointerType: "mouse" });
    await flush();
    now.value = 1200; // only 200 ms < 500 ms threshold
    picker.set("Sphere");
    canvas.dispatch("pointermove", { clientX: 400, clientY: 300, pointerType: "mouse" });
    await flush();

    expect(events.some((e) => e.type === "hover_dwell")).toBe(false);
    handle.stop();
  });

  describe("trailing pick when the throttle drops a move (#415)", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    /** Start a hover-only collector (unless `capture` adds more) with the default 250 ms throttle. */
    function startThrottled(
      picker: LitePickProbe,
      capture: { pointerMove?: boolean; clicks?: boolean } = {},
    ) {
      const canvas = makeCanvas();
      const now = { value: 1000 };
      const { ctx, events } = makeCtx(now);
      const handle = liteCollector({
        scene: emptyScene,
        camera: makeCamera(),
        canvas: canvas as unknown as HTMLCanvasElement,
        picker,
        pointerMoveThrottleMs: 250,
        capture: { ...offCapture, hoverDwell: true, ...capture },
        hoverDwell: { minDwellMs: 500 },
      }).start(ctx)!;
      const move = () =>
        canvas.dispatch("pointermove", { clientX: 400, clientY: 300, pointerType: "mouse" });
      /** Advance the collector clock and the timers together. */
      const advance = async (ms: number) => {
        now.value += ms;
        await vi.advanceTimersByTimeAsync(ms);
        await flush();
      };
      const act = (type: "pointerdown" | "click") =>
        canvas.dispatch(type, { clientX: 400, clientY: 300, button: 0, pointerType: "mouse" });
      return { handle, events, now, move, act, advance };
    }

    it("starts an episode when the move onto a mesh is throttled and the pointer rests", async () => {
      const picker = mutablePicker(undefined);
      const { handle, events, move, advance } = startThrottled(picker);

      move(); // t=1000, over empty space: picked, no hover
      await flush();
      await advance(100);
      picker.set("Cube");
      move(); // t=1100, onto the cube: inside the throttle window, dropped
      await advance(1000); // the pointer rests; the trailing pick resolves it

      // Leave the cube with a move that passes the throttle.
      picker.set(undefined);
      move(); // t=2100
      await flush();

      const hovers = events.filter((e) => e.type === "hover_dwell");
      expect(hovers).toHaveLength(1);
      // Timed from the dropped move that reached the cube, not from the pick.
      expect(hovers[0]).toMatchObject({ mesh: "Cube", dwellMs: 1000, source: "mouse" });
      handle.stop();
    });

    it("ends an episode on time when the move off a mesh is throttled", async () => {
      const picker = mutablePicker("Cube");
      const { handle, events, move, advance } = startThrottled(picker);

      move(); // t=1000, on the cube
      await flush();
      await advance(700);
      move(); // t=1700, still on the cube
      await flush();
      await advance(100);
      picker.set(undefined);
      move(); // t=1800, off the cube: dropped, then resolved by the trailing pick
      await advance(500);

      const hovers = events.filter((e) => e.type === "hover_dwell");
      expect(hovers).toHaveLength(1);
      expect(hovers[0]).toMatchObject({ mesh: "Cube", dwellMs: 800 });
      handle.stop();
    });

    it("does not report a mesh clicked before its throttled move was picked", async () => {
      const picker = mutablePicker(undefined);
      const { handle, events, move, act, advance } = startThrottled(picker);

      move(); // over empty space: picked
      await flush();
      await advance(50);
      picker.set("Cube");
      move(); // onto the cube: waits for the trailing pick
      await advance(20);
      act("pointerdown");
      await advance(80);
      act("click");
      await advance(2000);
      picker.set(undefined);
      move();
      await advance(300);

      expect(events.filter((e) => e.type === "hover_dwell")).toEqual([]);
      // Move, press, click, move: the waiting move used the press's pick.
      expect(picker.pick).toHaveBeenCalledTimes(4);
      handle.stop();
    });

    it("applies the waiting move at its own time when a press resolves it", async () => {
      const picker = mutablePicker("Cube");
      const { handle, events, move, act, advance } = startThrottled(picker);

      move(); // t=1000, on the cube
      await flush();
      await advance(700);
      move(); // t=1700, still on the cube
      await flush();
      await advance(100);
      picker.set(undefined);
      move(); // t=1800, off the cube: waits
      await advance(50);
      act("pointerdown"); // on empty space
      await flush();

      expect(events.filter((e) => e.type === "hover_dwell")).toMatchObject([
        { mesh: "Cube", dwellMs: 800, source: "mouse" },
      ]);
      handle.stop();
    });

    /** A picker whose picks finish when, and in the order, the test says. */
    function manualPicker() {
      const resolvers: Array<(hit: LitePickHit | undefined) => void> = [];
      const rejecters: Array<(reason: Error) => void> = [];
      const picker: LitePickProbe = {
        pick: vi.fn(
          () =>
            new Promise<LitePickHit | undefined>((resolve, reject) => {
              resolvers.push(resolve);
              rejecters.push(reject);
            }),
        ),
        dispose: vi.fn(),
      };
      /** Finish the `n`th pick (from 0) over `mesh`, or over empty space. */
      const land = async (n: number, mesh?: string) => {
        resolvers[n]!(mesh ? { point: undefined, mesh } : undefined);
        await flush();
      };
      /** Fail the `n`th pick, as a lost device or a disposed picker does. */
      const fail = async (n: number) => {
        rejecters[n]!(new Error("pick failed"));
        await flush();
      };
      return { picker, land, fail };
    }

    it("lets the click settle the move when the press's pick gives no result", async () => {
      const { picker, land } = manualPicker();
      const { handle, events, move, act, advance } = startThrottled(picker);

      move(); // pick 0
      await land(0);
      await advance(50);
      move(); // onto the cube: waits
      act("pointerdown"); // pick 1 never finishes
      await advance(20);
      act("click"); // pick 2
      await land(2, "Cube");
      await advance(250); // where the trailing pick would run
      await advance(2000);
      handle.stop();

      expect(events.filter((e) => e.type === "hover_dwell")).toEqual([]);
      expect(picker.pick).toHaveBeenCalledTimes(3); // the move needed no pick of its own
    });

    it.each(["pointerdown", "click"] as const)(
      "settles the move that led to the %s, not one made while it is picked",
      async (action) => {
        const { picker, land } = manualPicker();
        const { handle, events, move, act, advance } = startThrottled(picker);

        move(); // t=1000: pick 0
        await land(0);
        await advance(50);
        move(); // t=1050, onto the cube: waits
        act(action); // pick 1
        await advance(20);
        move(); // t=1070, on to the sphere: waits
        await land(1, "Cube");
        await advance(180); // t=1250: the trailing pick, pick 2
        await land(2, "Sphere");
        await advance(820); // t=2070
        handle.stop();

        expect(events.filter((e) => e.type === "hover_dwell")).toMatchObject([
          { mesh: "Sphere", dwellMs: 1000 },
        ]);
      },
    );

    it("ignores a pick that lands after the pick of a newer move", async () => {
      const { picker, land } = manualPicker();
      const { handle, events, move, advance } = startThrottled(picker);

      move(); // t=1000: pick 0, slow
      await advance(300);
      move(); // t=1300: pick 1
      await land(1, "Sphere");
      await land(0, "Cube");
      await advance(1000); // t=2300
      handle.stop();

      expect(events.filter((e) => e.type === "hover_dwell")).toMatchObject([
        { mesh: "Sphere", dwellMs: 1000 },
      ]);
    });

    // A pick can reject: the GPU device is lost, or a custom picker fails. Vitest also
    // fails the run for a rejection that nothing handles, which is what the host page saw.
    describe("when a pick fails", () => {
      let warn: ReturnType<typeof vi.spyOn>;
      beforeEach(() => {
        warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      });
      afterEach(() => warn.mockRestore());

      const hovers = (events: EventInput[]) => events.filter((e) => e.type === "hover_dwell");

      /**
       * Hover the cube from t=1000, let one more pick fail, then rest until t=2000. Nobody
       * knows where the pointer was, or what it pressed, so no hover may be reported.
       */
      async function hoverThrough(
        next: (h: ReturnType<typeof startThrottled>) => Promise<void>,
        capture?: Parameters<typeof startThrottled>[1],
      ) {
        const { picker, land, fail } = manualPicker();
        const h = startThrottled(picker, capture);
        h.move(); // pick 0
        await land(0, "Cube");
        await next(h);
        expect(picker.pick).toHaveBeenCalledTimes(2);
        await fail(1);
        await h.advance(2000 - h.now.value);
        h.handle.stop();
        expect(hovers(h.events)).toEqual([]);
        return h.events;
      }

      it("leaves out the hover when it was the trailing pick", async () => {
        await hoverThrough(async (h) => {
          await h.advance(50);
          h.move(); // waits
          await h.advance(200);
        });
      });

      it("leaves out the hover but sends the move when it was a move's pick", async () => {
        const events = await hoverThrough(
          async (h) => {
            await h.advance(300);
            h.move();
          },
          { pointerMove: true },
        );
        const moves = events.filter((e) => e.type === "pointer_move");
        expect(moves).toHaveLength(2);
        expect(moves[1]).toMatchObject({ screen: [0.5, 0.5], source: "mouse" });
        expect(moves[1]).not.toHaveProperty("hitMesh");
      });

      it("counts a press as an action when it was a press's pick", async () => {
        await hoverThrough(async (h) => {
          await h.advance(300);
          h.act("pointerdown");
        });
      });

      it("counts a click as an action and sends it when it was a click's pick", async () => {
        const events = await hoverThrough(
          async (h) => {
            await h.advance(300);
            h.act("click");
          },
          { clicks: true },
        );
        const clicks = events.filter((e) => e.type === "pointer_click");
        expect(clicks).toHaveLength(1);
        expect(clicks[0]).toMatchObject({ screen: [0.5, 0.5], button: 0, source: "mouse" });
        expect(clicks[0]).not.toHaveProperty("hitMesh");
      });

      it("leaves the move for a later pick to settle", async () => {
        const { picker, land, fail } = manualPicker();
        const { handle, events, move, act, advance } = startThrottled(picker);

        move(); // t=1000, on the sphere: pick 0
        await land(0, "Sphere");
        await advance(800);
        move(); // t=1800, onto the cube: pick 1
        await fail(1);
        await advance(50);
        act("pointerdown"); // t=1850: pick 2
        await land(2, "Cube");
        await advance(1000);
        handle.stop();

        // The press ends the sphere's hover when the pointer left it, not at stop().
        expect(events.filter((e) => e.type === "hover_dwell")).toMatchObject([
          { mesh: "Sphere", dwellMs: 800 },
        ]);
      });

      it("leaves out a hover that ends somewhere else after a failed move", async () => {
        const { picker, land, fail } = manualPicker();
        const { handle, events, move, advance } = startThrottled(picker);

        move(); // t=1000
        await land(0, "Cube");
        await advance(1000);
        move(); // t=2000, off the cube or not: unknown
        await fail(1);
        await advance(60_000);
        move(); // t=62000
        await land(2, "Sphere");
        await advance(1000);
        handle.stop();

        expect(hovers(events)).toMatchObject([{ mesh: "Sphere", dwellMs: 1000 }]);
      });

      it("counts only the time after the gap when the pointer is on the same mesh again", async () => {
        const { picker, land, fail } = manualPicker();
        const { handle, events, move, advance } = startThrottled(picker);

        move(); // t=1000
        await land(0, "Cube");
        await advance(1000);
        for (const n of [1, 2]) {
          move(); // t=2000 and t=32000
          await fail(n);
          await advance(30_000);
        }
        move(); // t=62000
        await land(3, "Cube");
        await advance(1000);
        handle.stop();

        expect(hovers(events)).toMatchObject([{ mesh: "Cube", dwellMs: 1000 }]);
      });

      it("reports a later hover as usual after a failed move and empty space", async () => {
        const { picker, land, fail } = manualPicker();
        const { handle, events, move, advance } = startThrottled(picker);

        move(); // t=1000
        await fail(0);
        await advance(300);
        move(); // t=1300
        await land(1);
        await advance(300);
        move(); // t=1600
        await land(2, "Cube");
        await advance(800);
        handle.stop();

        expect(hovers(events)).toMatchObject([{ mesh: "Cube", dwellMs: 800 }]);
      });

      it.each(["pointerdown", "click"] as const)(
        "counts a failed %s as an action on the mesh its waiting move lands on",
        async (action) => {
          const { picker, land, fail } = manualPicker();
          const { handle, events, move, act, advance } = startThrottled(picker);

          move(); // t=1000: pick 0
          await land(0);
          await advance(50);
          move(); // t=1050, onto the cube: waits
          act(action); // pick 1
          await fail(1);
          await advance(200); // t=1250: the trailing pick, pick 2
          await land(2, "Cube");
          await advance(1000);
          handle.stop();

          expect(picker.pick).toHaveBeenCalledTimes(3);
          expect(hovers(events)).toEqual([]);
        },
      );

      it("does not count a failed press as an action on a mesh reached after it", async () => {
        const { picker, land, fail } = manualPicker();
        const { handle, events, move, act, advance } = startThrottled(picker);

        move(); // t=1000: pick 0
        await land(0);
        act("pointerdown"); // on empty space: pick 1, slow
        await advance(300);
        move(); // t=1300: pick 2
        await land(2, "Cube");
        await fail(1);
        await advance(1000);
        handle.stop();

        expect(hovers(events)).toMatchObject([{ mesh: "Cube", dwellMs: 1000 }]);
      });

      it("leaves out the hover when only the last of two failed moves is settled later", async () => {
        const { picker, land, fail } = manualPicker();
        const { handle, events, move, act, advance } = startThrottled(picker);

        move(); // t=1000
        await land(0, "Cube");
        for (const n of [1, 2]) {
          await advance(1000);
          move(); // t=2000 and t=3000
          await fail(n);
        }
        act("pointerdown"); // settles the move at t=3000, not the one at t=2000
        await land(3, "Sphere");
        handle.stop();

        expect(hovers(events)).toEqual([]);
      });

      // A custom picker may run several picks at once, so they can finish in any order.
      it("ignores the failed pick of a move older than the last one resolved", async () => {
        const { picker, land, fail } = manualPicker();
        const { handle, events, move, advance } = startThrottled(picker);

        move(); // t=1000: pick 0, slow
        await advance(300);
        move(); // t=1300: pick 1
        await land(1, "Cube");
        await fail(0);
        await advance(1000);
        handle.stop();

        expect(hovers(events)).toMatchObject([{ mesh: "Cube", dwellMs: 1000 }]);
      });

      it("does not carry a failed press over to the hover of a newer move", async () => {
        const { picker, land, fail } = manualPicker();
        const { handle, events, move, act, advance } = startThrottled(picker);

        move(); // t=1000: pick 0, slow
        act("pointerdown"); // pick 1
        await fail(1);
        await advance(300);
        move(); // t=1300: pick 2
        await land(2, "Sphere");
        await land(0, "Cube"); // too late to count
        await advance(1000);
        handle.stop();

        expect(hovers(events)).toMatchObject([{ mesh: "Sphere", dwellMs: 1000 }]);
      });

      it("warns once per start, with the error", async () => {
        const { picker, fail } = manualPicker();
        const { handle, act } = startThrottled(picker);
        act("click");
        act("click");
        await fail(0);
        await fail(1);
        handle.stop();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
          expect.stringMatching(/^\[uptimizr\] a pick failed/),
          expect.objectContaining({ message: "pick failed" }),
        );
      });

      it("sends nothing, and stays quiet, when stop() came first", async () => {
        const { picker, fail } = manualPicker();
        const { handle, events, move, act, advance } = startThrottled(picker, {
          pointerMove: true,
          clicks: true,
        });
        move(); // pick 0
        act("pointerdown"); // pick 1
        act("click"); // pick 2
        handle.stop();
        for (const n of [0, 1, 2]) await fail(n);
        await advance(1000);
        expect(events).toEqual([]);
        expect(warn).not.toHaveBeenCalled();
      });
    });

    it("keeps what the press found when the move's own pick lands later and differs", async () => {
      const { picker, land } = manualPicker();
      const { handle, events, move, act, advance } = startThrottled(picker);

      move(); // pick 0, slow
      await advance(20);
      act("pointerdown"); // pick 1
      await land(1, "Cube");
      await land(0, "Sphere"); // the scene moved between the two picks
      await advance(2000);
      handle.stop();

      expect(events.filter((e) => e.type === "hover_dwell")).toEqual([]);
    });

    it("does not report a mesh pressed while its move's pick is still running", async () => {
      const { picker, land } = manualPicker();
      const { handle, events, move, act, advance } = startThrottled(picker);

      move(); // onto the cube: picked, but the result is slow
      await advance(20);
      act("pointerdown");
      await land(1, "Cube"); // the press's result lands first
      await land(0, "Cube");
      await advance(2000);
      handle.stop();

      expect(events.filter((e) => e.type === "hover_dwell")).toEqual([]);
    });

    it("keeps at most one trailing pick pending per throttle window", async () => {
      const picker = mutablePicker("Cube");
      const { handle, move, advance } = startThrottled(picker);

      move(); // picked
      await flush();
      for (let i = 0; i < 5; i++) {
        await advance(20);
        move(); // all inside the window
      }
      await advance(300);

      // One pick for the leading move and one trailing pick for the five dropped.
      expect(picker.pick).toHaveBeenCalledTimes(2);
      handle.stop();
    });

    it("drops a trailing pick that resolves after stop()", async () => {
      let resolvePick: ((hit: LitePickHit) => void) | undefined;
      let calls = 0;
      const picker: LitePickProbe = {
        pick: vi.fn<LitePickProbe["pick"]>(() => {
          calls++;
          // The leading pick misses; the trailing pick hangs until released.
          if (calls === 1) return Promise.resolve(undefined);
          return new Promise<LitePickHit>((r) => (resolvePick = r));
        }),
        dispose: vi.fn(),
      };
      const { handle, events, move, advance } = startThrottled(picker);

      move();
      await flush();
      await advance(50);
      move(); // dropped → trailing pick scheduled
      await advance(250); // the trailing pick starts and hangs
      expect(picker.pick).toHaveBeenCalledTimes(2);
      handle.stop();
      resolvePick?.({ point: undefined, mesh: "Cube" });
      await advance(2000);

      expect(events.some((e) => e.type === "hover_dwell")).toBe(false);
    });

    it("cancels a trailing pick still waiting for its timer on stop()", async () => {
      const picker = mutablePicker("Cube");
      const { handle, move, advance } = startThrottled(picker);

      move();
      await flush();
      await advance(50);
      move(); // dropped → trailing pick scheduled
      handle.stop();
      await advance(1000);

      expect(picker.pick).toHaveBeenCalledTimes(1);
    });
  });

  it("does not capture hover_dwell unless explicitly enabled (#48, ADR 0003)", async () => {
    const canvas = makeCanvas();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const picker = mutablePicker("Cube");
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: canvas as unknown as HTMLCanvasElement,
      picker,
      pointerMoveThrottleMs: 0,
      capture: offCapture,
    }).start(ctx)!;

    // No hover listener is attached when neither pointerMove nor hoverDwell is on.
    expect(canvas.count("pointermove")).toBe(0);
    canvas.dispatch("pointermove", { clientX: 400, clientY: 300, pointerType: "mouse" });
    await flush();
    expect(events.some((e) => e.type === "hover_dwell")).toBe(false);
    handle.stop();
  });
});

describe("liteCollector — resource_sample (#44)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const offCapture = {
    camera: false,
    perf: false,
    pointerMove: false,
    clicks: false,
    buttons: false,
    meshPicks: false,
    cameraGesture: false,
  };

  it("does not sample resource footprint by default (opt-in)", () => {
    const { ctx, events } = makeCtx();
    const handle = liteCollector({
      scene: emptyScene,
      camera: makeCamera(),
      canvas: makeCanvas() as unknown as HTMLCanvasElement,
      capture: offCapture,
    }).start(ctx)!;

    vi.advanceTimersByTime(60_000);
    expect(events.some((e) => e.type === "resource_sample")).toBe(false);
    handle.stop();
  });

  it("emits a low-rate JS-heap footprint sample when enabled (#44)", () => {
    const perf = globalThis.performance as unknown as { memory?: unknown };
    const original = perf.memory;
    perf.memory = { usedJSHeapSize: 5_000_000 };
    try {
      const { ctx, events } = makeCtx();
      const handle = liteCollector({
        scene: emptyScene,
        camera: makeCamera(),
        canvas: makeCanvas() as unknown as HTMLCanvasElement,
        capture: { ...offCapture, resourceSample: true },
        resourceSample: { intervalMs: 1000 },
      }).start(ctx)!;

      vi.advanceTimersByTime(1000);
      const samples = events.filter((e) => e.type === "resource_sample");
      expect(samples).toHaveLength(1);
      expect(samples[0]).toMatchObject({ type: "resource_sample", jsHeapBytes: 5_000_000 });
      // Lite exposes no schema-mapped GPU counters — those metrics are omitted.
      expect(samples[0]).not.toHaveProperty("triangles");

      handle.stop();
      // Detached on stop — the timer no longer fires.
      vi.advanceTimersByTime(5000);
      expect(events.filter((e) => e.type === "resource_sample")).toHaveLength(1);
    } finally {
      perf.memory = original;
    }
  });

  it("emits nothing when no heap metric is measurable (#44)", () => {
    const perf = globalThis.performance as unknown as { memory?: unknown };
    const original = perf.memory;
    delete perf.memory;
    try {
      const { ctx, events } = makeCtx();
      const handle = liteCollector({
        scene: emptyScene,
        camera: makeCamera(),
        canvas: makeCanvas() as unknown as HTMLCanvasElement,
        capture: { ...offCapture, resourceSample: true },
        resourceSample: { intervalMs: 1000 },
      }).start(ctx)!;

      vi.advanceTimersByTime(1000);
      expect(events.some((e) => e.type === "resource_sample")).toBe(false);
      handle.stop();
    } finally {
      if (original !== undefined) perf.memory = original;
    }
  });
});

/** A real client around the collector, so `pause()` goes through sdk-core. */
function pausableClient(collector: Collector) {
  const sent: AnyEvent[] = [];
  const client = new UptimizrClient({
    projectId: "p1",
    endpoint: "https://collect.example.com",
    flushIntervalMs: 0,
    transport: {
      send: async (batch) => {
        sent.push(...batch.events);
        return true;
      },
    },
  }).use(collector);
  const ofType = (type: string) => sent.filter((e) => e.type === type);
  /** The x of every position sent in events of this type. */
  const xs = (type: string) =>
    ofType(type).map((e) => (e as unknown as { position: number[] }).position[0]);
  return { client, ofType, xs };
}

describe("liteCollector across client.pause() and resume()", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("drops open measurements and never installs a second frame hook", async () => {
    const canvas = makeCanvas();
    const hooks: Array<(deltaMs: number) => void> = [];
    const frame = (deltaMs: number) => hooks.forEach((cb) => cb(deltaMs));
    const picker = makePicker({ point: [0, 0, 5], mesh: "hero" });
    const camera = makeCamera({ pos: [1, 0, 0], fov: 0.8 });
    const moveCamera = (x: number) => ((camera.worldMatrix as unknown as number[])[12] = x);
    const { client, ofType, xs } = pausableClient(
      liteCollector({
        scene: {
          meshes: [{ name: "hero", boundMin: [-1, -1, 4], boundMax: [1, 1, 6] }],
        } as unknown as SceneContext,
        camera,
        canvas: canvas as unknown as HTMLCanvasElement,
        picker,
        frameHook: (_scene, cb) => void hooks.push(cb),
        capture: { hoverDwell: true, meshVisibility: true },
        meshVisibility: { windowMs: 5000 },
      }),
    );
    client.start();
    const at = { clientX: 400, clientY: 300, pointerType: "mouse" };
    canvas.dispatch("pointermove", at);
    await flush();
    // A press on the hovered mesh would end the hover as an action, so miss it.
    vi.mocked(picker.pick).mockResolvedValueOnce(undefined);
    canvas.dispatch("pointerdown", at);
    await flush();
    vi.advanceTimersByTime(900);
    frame(16);

    canvas.dispatch("pointermove", at); // its GPU pick resolves during the pause
    client.pause();
    await flush();
    moveCamera(99);
    vi.advanceTimersByTime(60_000);
    frame(16);
    moveCamera(2);
    client.resume();
    expect(hooks).toHaveLength(1);

    canvas.dispatch("pointerup", at);
    vi.mocked(picker.pick).mockResolvedValue(undefined);
    canvas.dispatch("pointermove", at);
    await flush();
    vi.advanceTimersByTime(16);
    frame(20);
    vi.advanceTimersByTime(2000);
    await client.stop();

    expect(ofType("hover_dwell")).toEqual([]);
    expect(ofType("camera_gesture")).toEqual([]);
    expect(ofType("pointer_move")).toHaveLength(2);
    expect(ofType("mesh_visibility")).toMatchObject([{ mesh: "hero", visibleMs: 16 }]);
    expect(ofType("frame_perf")).toMatchObject([{ fps: 50 }]); // the hook drives the new run
    expect(xs("camera_sample")).toEqual([1, 2]);

    frame(16); // after stop the hook has nobody to call
    expect(hooks).toHaveLength(1);
  });
});
