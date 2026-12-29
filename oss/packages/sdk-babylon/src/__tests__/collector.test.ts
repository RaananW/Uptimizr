import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AbstractMesh, Scene, TransformNode } from "@babylonjs/core";
import type { AnyEvent } from "@uptimizr/schema";
import type {
  AggregatorConfig,
  Collector,
  CollectorContext,
  EventInput,
  Snapshot,
} from "@uptimizr/sdk-core";
import { createAggregator, UptimizrClient } from "@uptimizr/sdk-core";
import { babylonCollector } from "../collector.js";
import { readDeviceCaps } from "../device.js";
import { classifyCamera, readSceneMeta } from "../scene.js";

/**
 * A stand-in for Babylon's `Observable`, including its masks: an observer added
 * with a mask only sees events whose `type` is in it, and `hasSpecificMask`
 * reports whether any observer asked for a type.
 */
class FakeObservable<T> {
  observers: Array<{ cb: (e: T) => void; mask: number }> = [];
  add(cb: (e: T) => void, mask = -1) {
    const observer = { cb, mask };
    this.observers.push(observer);
    return observer as unknown as never;
  }
  remove(o: unknown) {
    this.observers = this.observers.filter((observer) => (observer as unknown) !== o);
    return true;
  }
  hasSpecificMask(mask: number) {
    return this.observers.some((o) => (o.mask & mask) !== 0);
  }
  trigger(e: T) {
    const type = (e as { type?: unknown } | null)?.type;
    for (const o of [...this.observers]) {
      if (typeof type !== "number" || (o.mask & type) !== 0) o.cb(e);
    }
  }
}

const POINTER_MOVE = 0x04;
const POINTER_PICK = 0x10;
const POINTER_TAP = 0x20;
const POINTER_DOUBLETAP = 0x40;
const POINTER_DOWN = 0x01;
const POINTER_UP = 0x02;
const POINTER_WHEEL = 0x08;
const KEY_DOWN = 0x01;
const KEY_UP = 0x02;

function makeEngine() {
  return {
    getFps: () => 60,
    getRenderWidth: () => 800,
    getRenderHeight: () => 600,
    isWebGPU: false,
    webGLVersion: 2,
    getGlInfo: () => ({ vendor: "Acme", renderer: "GPU-9000" }),
    getCaps: () => ({ maxTextureSize: 8192 }),
    getAspectRatio: () => 800 / 600,
    onContextLostObservable: new FakeObservable<unknown>(),
    onContextRestoredObservable: new FakeObservable<unknown>(),
    onBeforeShaderCompilationObservable: new FakeObservable<unknown>(),
    onAfterShaderCompilationObservable: new FakeObservable<unknown>(),
  };
}

function makeScene() {
  const onPointerObservable = new FakeObservable<unknown>();
  const onKeyboardObservable = new FakeObservable<unknown>();
  const onBeforeRenderObservable = new FakeObservable<unknown>();
  const engine = makeEngine();
  const scene = {
    activeCamera: {
      globalPosition: { x: 1, y: 2, z: 3 },
      getForwardRay: () => ({ direction: { x: 0, y: 0, z: 1 } }),
      fov: 0.8,
      minZ: 0.1,
      getTarget: () => ({ x: 0, y: 0, z: 0 }),
    },
    pointerX: 400,
    pointerY: 300,
    onPointerObservable,
    onKeyboardObservable,
    onBeforeRenderObservable,
    getActiveIndices: () => 360_000,
    getTotalVertices: () => 90_000,
    getEngine: () => engine,
  };
  return {
    scene: scene as unknown as Scene,
    onPointerObservable,
    onKeyboardObservable,
    onBeforeRenderObservable,
    engine,
  };
}

function makeCtx(now = { value: 1000 }, config: Record<string, unknown> = {}) {
  const events: EventInput[] = [];
  const state: { positionProvider?: (() => [number, number, number] | undefined) | undefined } = {};
  const ctx = {
    config: config as never,
    sessionId: "s1",
    emit: (e: EventInput) => events.push(e),
    track: () => {},
    trackInput: (
      action: string,
      opts: { source?: string; code?: string; button?: number; pressed?: boolean } = {},
    ) =>
      events.push({
        type: "input_action",
        action,
        source: opts.source ?? "keyboard",
        ...(opts.code ? { code: opts.code } : {}),
        ...(typeof opts.button === "number" ? { button: opts.button } : {}),
        ...(typeof opts.pressed === "boolean" ? { pressed: opts.pressed } : {}),
      } as EventInput),
    reportCapabilityChange: () => {},
    setScene: () => {},
    setPositionProvider: (provider: (() => [number, number, number] | undefined) | undefined) => {
      state.positionProvider = provider;
    },
    createAggregation: (config: AggregatorConfig) => {
      // Mirror production: snapshots flow through a real main-thread aggregator
      // whose finalized events land in the same `events` sink, so the existing
      // event-shape assertions exercise the snapshot → aggregator → emit path.
      const aggregator = createAggregator({ ...config, emit: (e) => events.push(e) });
      return (s: Snapshot) => aggregator.ingest(s);
    },
    now: () => now.value,
  } satisfies CollectorContext;
  return { ctx, events, now, state };
}

/**
 * Pointer-move harness (#404, #405). The connector resolves moves with its own
 * `scene.pick`, so the hit is whatever `state.under` holds when it picks. Each
 * move's `pickInfo` is a counting getter standing in for Babylon's lazy move pick
 * (reading it is what makes Babylon pick), so tests can assert it is never read.
 */
function pointerHarness(scene: Scene, onPointerObservable: FakeObservable<unknown>) {
  const state: { under: unknown; lazyPickReads: number } = { under: null, lazyPickReads: 0 };
  const pick = vi.fn((..._args: unknown[]) => state.under);
  (scene as unknown as { pick: unknown }).pick = pick;
  const move = (pointerType?: string) =>
    onPointerObservable.trigger({
      type: POINTER_MOVE,
      event: pointerType ? { pointerType } : {},
      get pickInfo() {
        state.lazyPickReads++;
        return null;
      },
    });
  return { state, pick, move };
}

/** Run `body` with `document.pointerLockElement` set to `canvas` (ADR 0034). */
function withPointerLock(canvas: unknown, body: () => void): void {
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = { pointerLockElement: canvas };
  try {
    body();
  } finally {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  }
}

describe("babylonCollector", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("emits an initial camera_sample with pose", () => {
    const { scene } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

    const cam = events.find((e) => e.type === "camera_sample");
    expect(cam).toMatchObject({
      type: "camera_sample",
      position: [1, 2, 3],
      direction: [0, 0, 1],
      target: [0, 0, 0],
      fov: 0.8,
    });
    handle.stop();
  });

  it("registers a best-effort camera position provider and clears it on stop (#154)", () => {
    const { scene } = makeScene();
    const { ctx, state } = makeCtx();
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

    // While running, the provider returns the tracked camera's global position —
    // the client stamps this onto runtime_error / graphics_diagnostic events.
    expect(typeof state.positionProvider).toBe("function");
    expect(state.positionProvider!()).toEqual([1, 2, 3]);

    handle.stop();
    // Teardown clears the provider so no stale camera is referenced.
    expect(state.positionProvider).toBeUndefined();
  });

  it("position provider returns undefined when the camera position isn't finite (#154)", () => {
    const { scene } = makeScene();
    (
      scene as unknown as { activeCamera: { globalPosition: { x: number; y: number; z: number } } }
    ).activeCamera.globalPosition = {
      x: Number.NaN,
      y: 0,
      z: 0,
    };
    const { ctx, state } = makeCtx();
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

    expect(state.positionProvider!()).toBeUndefined();
    handle.stop();
  });

  it("captures camera projection intrinsics (fov/aspect/near) on camera_sample (#22)", () => {
    const { scene } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

    const cam = events.find((e) => e.type === "camera_sample");
    expect(cam).toMatchObject({
      type: "camera_sample",
      fov: 0.8,
      aspect: 800 / 600,
      near: 0.1,
    });
    handle.stop();
  });

  it("omits aspect/near when the engine/camera don't expose them (#22)", () => {
    const { scene } = makeScene();
    const mutableCam = (scene as unknown as { activeCamera: Record<string, unknown> }).activeCamera;
    delete mutableCam.minZ;
    (scene as unknown as { getEngine: () => Record<string, unknown> }).getEngine = () => ({
      getFps: () => 60,
      getRenderWidth: () => 800,
      getRenderHeight: () => 600,
    });
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

    const cam = events.find((e) => e.type === "camera_sample");
    expect(cam).not.toHaveProperty("aspect");
    expect(cam).not.toHaveProperty("near");
    handle.stop();
  });

  it("attaches a gaze hit-point to camera_sample when gaze capture is enabled (ADR 0030)", () => {
    const { scene } = makeScene();
    (scene as unknown as { pickWithRay: unknown }).pickWithRay = () => ({
      hit: true,
      pickedPoint: { x: 4, y: 5, z: 6 },
      pickedMesh: { name: "Wall" },
    });
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { perf: false, gaze: true } }).start(ctx)!;

    expect(events.find((e) => e.type === "camera_sample")).toMatchObject({
      type: "camera_sample",
      hitPoint: [4, 5, 6],
      hitMesh: "Wall",
    });
    handle.stop();
  });

  it("omits gaze fields when gaze capture is disabled", () => {
    const { scene } = makeScene();
    const pick = vi.fn(() => ({
      hit: true,
      pickedPoint: { x: 4, y: 5, z: 6 },
      pickedMesh: { name: "Wall" },
    }));
    (scene as unknown as { pickWithRay: unknown }).pickWithRay = pick;
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

    const cam = events.find((e) => e.type === "camera_sample");
    expect(cam).not.toHaveProperty("hitPoint");
    expect(cam).not.toHaveProperty("hitMesh");
    expect(pick).not.toHaveBeenCalled();
    handle.stop();
  });

  it("leaves gaze fields unset on a ray miss", () => {
    const { scene } = makeScene();
    (scene as unknown as { pickWithRay: unknown }).pickWithRay = () => ({ hit: false });
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { perf: false, gaze: true } }).start(ctx)!;

    const cam = events.find((e) => e.type === "camera_sample");
    expect(cam).not.toHaveProperty("hitPoint");
    expect(cam).not.toHaveProperty("hitMesh");
    handle.stop();
  });

  it("records the explicit camera instead of scene.activeCamera", () => {
    const { scene } = makeScene();
    const explicit = {
      globalPosition: { x: 7, y: 8, z: 9 },
      getForwardRay: () => ({ direction: { x: 1, y: 0, z: 0 } }),
      getTarget: () => ({ x: 8, y: 8, z: 9 }),
    } as unknown as Parameters<typeof babylonCollector>[0]["camera"];
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, camera: explicit, capture: { perf: false } }).start(
      ctx,
    )!;

    expect(events.find((e) => e.type === "camera_sample")).toMatchObject({
      position: [7, 8, 9],
      direction: [1, 0, 0],
    });
    handle.stop();
  });

  it("falls back to activeCameras[0] when activeCamera is null (multi-camera rig)", () => {
    const { scene } = makeScene();
    const rigCam = {
      name: "main",
      globalPosition: { x: 5, y: 0, z: 0 },
      getForwardRay: () => ({ direction: { x: -1, y: 0, z: 0 } }),
      getTarget: () => ({ x: 0, y: 0, z: 0 }),
    };
    const mutable = scene as unknown as {
      activeCamera: unknown;
      activeCameras: unknown[];
    };
    mutable.activeCamera = null;
    mutable.activeCameras = [rigCam, { name: "inset" }];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

    expect(events.find((e) => e.type === "camera_sample")).toMatchObject({
      position: [5, 0, 0],
      direction: [-1, 0, 0],
    });
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    handle.stop();
  });

  it("emits throttled pointer_move with normalized screen and pick", () => {
    const { scene, onPointerObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = babylonCollector({ scene, pointerMoveThrottleMs: 250 }).start(ctx)!;
    const { state, move } = pointerHarness(scene, onPointerObservable);
    state.under = { hit: true, pickedPoint: { x: 4, y: 5, z: 6 }, pickedMesh: { name: "Cube" } };

    move();
    move(); // within throttle window → dropped
    now.value = 1300;
    move(); // after window → emitted

    const moves = events.filter((e) => e.type === "pointer_move");
    expect(moves).toHaveLength(2);
    expect(moves[0]).toMatchObject({ screen: [0.5, 0.5], hitMesh: "Cube", hitPoint: [4, 5, 6] });
    handle.stop();
  });

  // #414: `scene.pointerX/Y` and `scene.pick` are CSS pixels; the render size is
  // CSS / hardware scaling level. Level 0.5 is `adaptToDeviceRatio` on a 2×
  // display; level 2 is an app rendering at half resolution. The canvas is
  // 800×600 CSS pixels in both cases.
  it.each([
    { level: 0.5, renderW: 1600, renderH: 1200 },
    { level: 2, renderW: 400, renderH: 300 },
  ])(
    "normalises screen and centres the locked pick in CSS pixels at scaling level $level (#414)",
    ({ level, renderW, renderH }) => {
      const { scene, onPointerObservable, engine } = makeScene();
      Object.assign(engine, {
        getRenderWidth: () => renderW,
        getRenderHeight: () => renderH,
        getHardwareScalingLevel: () => level,
      });
      // Near the bottom-right corner of the 800×600 CSS canvas.
      Object.assign(scene, { pointerX: 760, pointerY: 570 });
      const { ctx, events } = makeCtx();
      const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;
      const { state, move } = pointerHarness(scene, onPointerObservable);
      state.under = { hit: true, pickedPoint: { x: 0, y: 0, z: 0 }, pickedMesh: { name: "Box" } };

      move();
      onPointerObservable.trigger({ type: POINTER_TAP, event: { button: 0 }, pickInfo: null });
      expect(events.find((e) => e.type === "pointer_move")).toMatchObject({
        screen: [0.95, 0.95],
      });
      expect(events.find((e) => e.type === "pointer_click")).toMatchObject({
        screen: [0.95, 0.95],
      });

      // Pointer-locked: the crosshair pick goes to the CSS centre, which
      // `scene.pick` scales to the render centre itself.
      const canvas = { id: "render-canvas" };
      Object.assign(engine, { getRenderingCanvas: () => canvas });
      const pick = vi.fn(() => state.under);
      (scene as unknown as { pick: unknown }).pick = pick;
      withPointerLock(canvas, () => {
        onPointerObservable.trigger({ type: POINTER_TAP, event: { button: 0 }, pickInfo: null });
      });
      expect(pick).toHaveBeenCalledWith(400, 300);
      handle.stop();
    },
  );

  it("picks only the moves that emit, never Babylon's lazy move pick (#404)", () => {
    const { scene, onPointerObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = babylonCollector({
      scene,
      pointerMoveThrottleMs: 250,
      capture: { camera: false, perf: false },
    }).start(ctx)!;
    const { state, pick, move } = pointerHarness(scene, onPointerObservable);

    // 20 moves 20 ms apart span 400 ms: the 250 ms throttle admits two of them.
    for (let i = 0; i < 20; i++) {
      move();
      now.value += 20;
    }

    expect(events.filter((e) => e.type === "pointer_move")).toHaveLength(2);
    expect(pick).toHaveBeenCalledTimes(2);
    expect(state.lazyPickReads).toBe(0);
    handle.stop();
  });

  it("does not pick on moves when neither pointer_move nor hover_dwell is captured (#404)", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { camera: false, perf: false, pointerMove: false },
    }).start(ctx)!;
    const { state, pick, move } = pointerHarness(scene, onPointerObservable);

    for (let i = 0; i < 5; i++) move();
    // Wheel events never pick either: the wheel gesture bracket only reads the camera.
    onPointerObservable.trigger({
      type: 0x08,
      event: {},
      get pickInfo() {
        state.lazyPickReads++;
        return null;
      },
    });

    expect(pick).not.toHaveBeenCalled();
    expect(state.lazyPickReads).toBe(0);
    handle.stop();
  });

  it("move picks admit ordinary meshes, at the pointer, without changing the scene (#405)", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { camera: false, perf: false } }).start(ctx)!;
    const { state, pick, move } = pointerHarness(scene, onPointerObservable);
    state.under = { hit: true, pickedPoint: { x: 0, y: 1, z: 0 }, pickedMesh: { name: "Box" } };

    move();

    expect(events.find((e) => e.type === "pointer_move")).toMatchObject({ hitMesh: "Box" });
    const [x, y, predicate] = pick.mock.calls[0] as [number, number, (m: unknown) => boolean];
    expect([x, y]).toEqual([400, 300]);
    // A plain mesh: no action manager, no `enablePointerMoveEvents`. Babylon's own
    // move predicate rejects it; the connector's admits it like a click would.
    const mesh = (over: Record<string, unknown> = {}) => ({
      isPickable: true,
      isVisible: true,
      isReady: () => true,
      isEnabled: () => true,
      layerMask: 0x0fffffff,
      enablePointerMoveEvents: false,
      ...over,
    });
    expect(predicate(mesh())).toBe(true);
    expect(predicate(mesh({ isPickable: false }))).toBe(false);
    expect(predicate(mesh({ isVisible: false }))).toBe(false);
    expect(predicate(mesh({ isEnabled: () => false }))).toBe(false);
    // A host click predicate, when set, decides instead (hover matches clicks).
    (scene as unknown as { pointerDownPredicate: unknown }).pointerDownPredicate = () => false;
    expect(predicate(mesh())).toBe(false);
    // The host's own move-picking settings are left untouched.
    expect(scene).not.toHaveProperty("pointerMovePredicate");
    expect(scene).not.toHaveProperty("constantlyUpdateMeshUnderPointer");
    handle.stop();
  });

  it("reuses one centre pick per frame for moves while pointer-locked (#404)", () => {
    const { scene, onPointerObservable, engine } = makeScene();
    const canvas = { id: "render-canvas" };
    const eng = engine as unknown as { getRenderingCanvas: () => unknown; frameId: number };
    eng.getRenderingCanvas = () => canvas;
    eng.frameId = 7;
    const { ctx, events } = makeCtx();
    withPointerLock(canvas, () => {
      // Every move emits ("frame" cadence) and hover is on, so nothing is throttled:
      // only the per-frame reuse bounds the picks.
      const handle = babylonCollector({
        scene,
        sampling: { pointerMove: "frame" },
        capture: { camera: false, perf: false, hoverDwell: true },
      }).start(ctx)!;
      const { state, pick, move } = pointerHarness(scene, onPointerObservable);
      state.under = {
        hit: true,
        pickedPoint: { x: 1, y: 1, z: 1 },
        pickedMesh: { name: "Exhibit" },
      };

      for (let i = 0; i < 5; i++) move();
      expect(pick).toHaveBeenCalledTimes(1);
      expect(pick).toHaveBeenCalledWith(400, 300);
      eng.frameId = 8;
      for (let i = 0; i < 5; i++) move();
      expect(pick).toHaveBeenCalledTimes(2);

      const moves = events.filter((e) => e.type === "pointer_move");
      expect(moves).toHaveLength(10);
      expect(moves[9]).toMatchObject({ screen: [0.5, 0.5], hitMesh: "Exhibit" });
      expect(state.lazyPickReads).toBe(0);
      handle.stop();
    });
  });

  it("re-picks the centre for each discrete event while pointer-locked (ADR 0034)", () => {
    const { scene, onPointerObservable, engine } = makeScene();
    const canvas = { id: "render-canvas" };
    const eng = engine as unknown as { getRenderingCanvas: () => unknown; frameId: number };
    eng.getRenderingCanvas = () => canvas;
    eng.frameId = 3;
    const { ctx, events } = makeCtx();
    withPointerLock(canvas, () => {
      const handle = babylonCollector({ scene, capture: { camera: false, perf: false } }).start(
        ctx,
      )!;
      const { state, pick } = pointerHarness(scene, onPointerObservable);
      state.under = {
        hit: true,
        pickedPoint: { x: 1, y: 1, z: 1 },
        pickedMesh: { name: "Exhibit" },
      };

      onPointerObservable.trigger({ type: POINTER_DOWN, event: { button: 0 }, pickInfo: null });
      onPointerObservable.trigger({ type: POINTER_UP, event: { button: 0 }, pickInfo: null });
      onPointerObservable.trigger({ type: POINTER_TAP, event: { button: 0 }, pickInfo: null });

      expect(pick).toHaveBeenCalledTimes(3);
      expect(events.find((e) => e.type === "pointer_click")).toMatchObject({ hitMesh: "Exhibit" });
      handle.stop();
    });
  });

  it("emits pointer_click on tap with button", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene }).start(ctx)!;

    onPointerObservable.trigger({ type: POINTER_TAP, event: { button: 0 }, pickInfo: null });
    expect(events.find((e) => e.type === "pointer_click")).toMatchObject({
      type: "pointer_click",
      screen: [0.5, 0.5],
      button: 0,
    });
    handle.stop();
  });

  it("does not ask for double taps, so Babylon keeps reporting every click as a tap", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene }).start(ctx)!;

    // Asking for double taps is what turns on Babylon's double-click detection.
    expect(onPointerObservable.hasSpecificMask(POINTER_DOUBLETAP)).toBe(false);
    for (let i = 0; i < 5; i++) {
      onPointerObservable.trigger({ type: POINTER_DOWN, event: { button: 0 }, pickInfo: null });
      onPointerObservable.trigger({ type: POINTER_TAP, event: { button: 0 }, pickInfo: null });
    }
    expect(events.filter((e) => e.type === "pointer_click")).toHaveLength(5);
    handle.stop();
  });

  it("counts a double tap as a click when the app listens for double taps", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx, events } = makeCtx();
    // The app's own handler: subscribing to every type turns detection on, so
    // Babylon reports every second quick click as a double tap.
    const appTaps: number[] = [];
    onPointerObservable.add((info) => {
      const type = (info as { type: number }).type;
      if (type === POINTER_TAP || type === POINTER_DOUBLETAP) appTaps.push(type);
    });
    const handle = babylonCollector({ scene }).start(ctx)!;

    // Five quick clicks: tap, double tap, tap, double tap, tap.
    for (let i = 0; i < 5; i++) {
      const type = i % 2 === 1 ? POINTER_DOUBLETAP : POINTER_TAP;
      onPointerObservable.trigger({ type: POINTER_DOWN, event: { button: 0 }, pickInfo: null });
      onPointerObservable.trigger({ type, event: { button: 0 }, pickInfo: null });
    }
    expect(appTaps).toHaveLength(5);
    expect(events.filter((e) => e.type === "pointer_click")).toHaveLength(5);

    // Stopping removes the double-tap observer along with the main one.
    handle.stop();
    expect(onPointerObservable.observers).toHaveLength(1);
  });

  it("attaches texture-space uv to pointer_click from the pick (#149)", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene }).start(ctx)!;

    onPointerObservable.trigger({
      type: POINTER_TAP,
      event: { button: 0 },
      pickInfo: {
        hit: true,
        pickedPoint: { x: 1, y: 2, z: 3 },
        pickedMesh: { name: "Sneaker" },
        getTextureCoordinates: () => ({ x: 0.25, y: 0.75 }),
      },
    });
    expect(events.find((e) => e.type === "pointer_click")).toMatchObject({
      type: "pointer_click",
      hitMesh: "Sneaker",
      uv: [0.25, 0.75],
    });
    handle.stop();
  });

  it("omits uv on pointer_click when the mesh has no texture coordinates (#149)", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene }).start(ctx)!;

    onPointerObservable.trigger({
      type: POINTER_TAP,
      event: { button: 0 },
      pickInfo: {
        hit: true,
        pickedPoint: { x: 1, y: 2, z: 3 },
        pickedMesh: { name: "Sneaker" },
        getTextureCoordinates: () => null,
      },
    });
    const click = events.find((e) => e.type === "pointer_click");
    expect(click).toMatchObject({ type: "pointer_click", hitMesh: "Sneaker" });
    expect(click).not.toHaveProperty("uv");
    handle.stop();
  });

  it("reports the crosshair (centre) and re-picks at the viewport centre while pointer-locked (ADR 0034)", () => {
    const { scene, onPointerObservable, engine } = makeScene();
    // Stale cursor far from centre — locked it must be ignored in favour of centre.
    (scene as unknown as { pointerX: number; pointerY: number }).pointerX = 700;
    (scene as unknown as { pointerX: number; pointerY: number }).pointerY = 100;
    const canvas = { id: "render-canvas" };
    (engine as unknown as { getRenderingCanvas: () => unknown }).getRenderingCanvas = () => canvas;
    const pick = vi.fn(() => ({
      hit: true,
      pickedPoint: { x: 1, y: 1, z: 1 },
      pickedMesh: { name: "Exhibit" },
    }));
    (scene as unknown as { pick: unknown }).pick = pick;
    const { ctx, events } = makeCtx();

    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = { pointerLockElement: canvas };
    try {
      const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

      onPointerObservable.trigger({ type: POINTER_TAP, event: { button: 0 }, pickInfo: null });

      expect(events.find((e) => e.type === "pointer_click")).toMatchObject({
        type: "pointer_click",
        screen: [0.5, 0.5],
        hitMesh: "Exhibit",
        hitPoint: [1, 1, 1],
      });
      // Re-picked at the render-target centre (800/2, 600/2), not the stale cursor.
      expect(pick).toHaveBeenCalledWith(400, 300);
      handle.stop();
    } finally {
      if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = prevDoc;
    }
  });

  it("emits a camera_gesture when the view turns between pointer down and up (ADR 0025)", () => {
    const { scene, onPointerObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    // An arc-rotate-style camera: explicit pivot (target) + distance (radius).
    const cam = {
      globalPosition: { x: 0, y: 0, z: -10 },
      getForwardRay: () => ({ direction: { ...cam.forward } }),
      getTarget: () => ({ x: 0, y: 0, z: 0 }),
      upVector: { x: 0, y: 1, z: 0 },
      radius: 10,
      fov: 0.8,
      forward: { x: 0, y: 0, z: 1 },
    };
    (scene as unknown as { activeCamera: unknown }).activeCamera = cam;
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

    onPointerObservable.trigger({ type: POINTER_DOWN, event: { button: 0 }, pickInfo: null });
    // Orbit the view ~45° around the pivot before releasing.
    cam.forward = { x: Math.SQRT1_2, y: 0, z: Math.SQRT1_2 };
    now.value = 1400;
    onPointerObservable.trigger({ type: POINTER_UP, event: { button: 0 }, pickInfo: null });

    const gesture = events.find((e) => e.type === "camera_gesture");
    expect(gesture).toMatchObject({ type: "camera_gesture", kind: "orbit", durationMs: 400 });
    expect((gesture as { orbitDeg: number }).orbitDeg).toBeGreaterThan(40);
    expect(gesture).not.toHaveProperty("mesh");
    handle.stop();
  });

  it("emits a dolly camera_gesture for a wheel burst on an arc-rotate camera (ADR 0060)", () => {
    const { scene, onPointerObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    // A perspective arc-rotate camera: the wheel changes its radius, not its fov (#498).
    const cam = {
      globalPosition: { x: 0, y: 0, z: -10 },
      getForwardRay: () => ({ direction: { x: 0, y: 0, z: 1 } }),
      getTarget: () => ({ x: 0, y: 0, z: 0 }),
      upVector: { x: 0, y: 1, z: 0 },
      radius: 10,
      fov: 0.8,
    };
    (scene as unknown as { activeCamera: unknown }).activeCamera = cam;
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

    onPointerObservable.trigger({ type: POINTER_WHEEL, event: { deltaY: -100 } });
    cam.radius = 8;
    cam.globalPosition = { x: 0, y: 0, z: -8 };
    now.value = 1120;
    onPointerObservable.trigger({ type: POINTER_WHEEL, event: { deltaY: -100 } });
    cam.radius = 5;
    cam.globalPosition = { x: 0, y: 0, z: -5 };
    expect(events.some((e) => e.type === "camera_gesture")).toBe(false);

    vi.advanceTimersByTime(200);
    const gesture = events.find((e) => e.type === "camera_gesture");
    expect(gesture).toMatchObject({ type: "camera_gesture", kind: "dolly", durationMs: 120 });
    expect((gesture as { zoomRatio: number }).zoomRatio).toBeCloseTo(2, 5);

    // Stopping removes the wheel observer and drops an open burst.
    onPointerObservable.trigger({ type: POINTER_WHEEL, event: { deltaY: -100 } });
    handle.stop();
    expect(onPointerObservable.observers.some((o) => (o.mask & POINTER_WHEEL) !== 0)).toBe(false);
    vi.advanceTimersByTime(500);
    expect(events.filter((e) => e.type === "camera_gesture")).toHaveLength(1);
  });

  it("does not emit a camera_gesture when the camera holds still through a press", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

    onPointerObservable.trigger({ type: POINTER_DOWN, event: { button: 0 }, pickInfo: null });
    onPointerObservable.trigger({ type: POINTER_UP, event: { button: 0 }, pickInfo: null });

    expect(events.some((e) => e.type === "camera_gesture")).toBe(false);
    handle.stop();
  });

  it("does not capture camera_gesture when disabled", () => {
    const { scene, onPointerObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const cam = {
      globalPosition: { x: 0, y: 0, z: -10 },
      getForwardRay: () => ({ direction: { ...cam.forward } }),
      getTarget: () => ({ x: 0, y: 0, z: 0 }),
      radius: 10,
      forward: { x: 0, y: 0, z: 1 },
    };
    (scene as unknown as { activeCamera: unknown }).activeCamera = cam;
    const handle = babylonCollector({
      scene,
      capture: { perf: false, cameraGesture: false },
    }).start(ctx)!;

    onPointerObservable.trigger({ type: POINTER_DOWN, event: { button: 0 }, pickInfo: null });
    cam.forward = { x: Math.SQRT1_2, y: 0, z: Math.SQRT1_2 };
    onPointerObservable.trigger({ type: POINTER_UP, event: { button: 0 }, pickInfo: null });

    expect(events.some((e) => e.type === "camera_gesture")).toBe(false);
    handle.stop();
  });

  it("maps the DOM pointerType to an input source (ADR 0011)", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene }).start(ctx)!;

    onPointerObservable.trigger({
      type: POINTER_TAP,
      event: { button: 0, pointerType: "touch" },
      pickInfo: null,
    });
    onPointerObservable.trigger({
      type: POINTER_TAP,
      event: { button: 0, pointerType: "pen" },
      pickInfo: null,
    });
    onPointerObservable.trigger({
      type: POINTER_TAP,
      event: { button: 0, pointerType: "wand" },
      pickInfo: null,
    });
    onPointerObservable.trigger({ type: POINTER_TAP, event: { button: 0 }, pickInfo: null });

    const clicks = events.filter((e) => e.type === "pointer_click");
    expect(clicks[0]).toMatchObject({ source: "touch" });
    expect(clicks[1]).toMatchObject({ source: "pen" });
    expect(clicks[2]).toMatchObject({ source: "other" });
    expect(clicks[3]).not.toHaveProperty("source");
    handle.stop();
  });

  it("emits pointer_down and pointer_up with the button", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene }).start(ctx)!;

    onPointerObservable.trigger({ type: POINTER_DOWN, event: { button: 2 }, pickInfo: null });
    onPointerObservable.trigger({ type: POINTER_UP, event: { button: 2 }, pickInfo: null });

    expect(events.find((e) => e.type === "pointer_down")).toMatchObject({
      type: "pointer_down",
      screen: [0.5, 0.5],
      button: 2,
    });
    expect(events.find((e) => e.type === "pointer_up")).toMatchObject({
      type: "pointer_up",
      screen: [0.5, 0.5],
      button: 2,
    });
    handle.stop();
  });

  it("captures only allowlisted keys as input_action, mapping code to the bound action", () => {
    const { scene, onKeyboardObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      keyBindings: { KeyN: "next-camera" },
    }).start(ctx)!;

    // Bound key down -> mapped action, pressed true.
    onKeyboardObservable.trigger({ type: KEY_DOWN, event: { code: "KeyN", repeat: false } });
    // Bound key up -> pressed false.
    onKeyboardObservable.trigger({ type: KEY_UP, event: { code: "KeyN", repeat: false } });
    // Auto-repeat down is dropped.
    onKeyboardObservable.trigger({ type: KEY_DOWN, event: { code: "KeyN", repeat: true } });
    // Unbound key is ignored.
    onKeyboardObservable.trigger({ type: KEY_DOWN, event: { code: "KeyZ", repeat: false } });

    const inputs = events.filter((e) => e.type === "input_action");
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).toMatchObject({
      type: "input_action",
      action: "next-camera",
      source: "keyboard",
      code: "KeyN",
      pressed: true,
    });
    expect(inputs[1]).toMatchObject({ action: "next-camera", pressed: false });
    handle.stop();
  });

  it("does not subscribe to keyboard when no keyBindings are provided", () => {
    const { scene, onKeyboardObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene }).start(ctx)!;

    expect(onKeyboardObservable.observers).toHaveLength(0);
    onKeyboardObservable.trigger({ type: KEY_DOWN, event: { code: "KeyN", repeat: false } });
    expect(events.some((e) => e.type === "input_action")).toBe(false);
    handle.stop();
  });

  it("removes the keyboard observer on stop", () => {
    const { scene, onKeyboardObservable } = makeScene();
    const { ctx } = makeCtx();
    const handle = babylonCollector({ scene, keyBindings: { KeyN: "next" } }).start(ctx)!;
    expect(onKeyboardObservable.observers).toHaveLength(1);
    handle.stop();
    expect(onKeyboardObservable.observers).toHaveLength(0);
  });

  it("does not emit button events when the buttons channel is off", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { buttons: false } }).start(ctx)!;

    onPointerObservable.trigger({ type: POINTER_DOWN, event: { button: 0 }, pickInfo: null });
    onPointerObservable.trigger({ type: POINTER_UP, event: { button: 0 }, pickInfo: null });

    expect(events.some((e) => e.type === "pointer_down" || e.type === "pointer_up")).toBe(false);
    handle.stop();
  });

  it("emits mesh_interaction on pick", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene }).start(ctx)!;

    onPointerObservable.trigger({
      type: POINTER_PICK,
      event: {},
      pickInfo: { hit: true, pickedPoint: { x: 7, y: 8, z: 9 }, pickedMesh: { name: "Door" } },
    });
    expect(events.find((e) => e.type === "mesh_interaction")).toMatchObject({
      type: "mesh_interaction",
      mesh: "Door",
      kind: "pick",
      point: [7, 8, 9],
    });
    handle.stop();
  });

  it("attaches texture-space uv to mesh_interaction from the pick (#149)", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene }).start(ctx)!;

    onPointerObservable.trigger({
      type: POINTER_PICK,
      event: {},
      pickInfo: {
        hit: true,
        pickedPoint: { x: 7, y: 8, z: 9 },
        pickedMesh: { name: "Door" },
        getTextureCoordinates: () => ({ x: 0.1, y: 0.2 }),
      },
    });
    expect(events.find((e) => e.type === "mesh_interaction")).toMatchObject({
      type: "mesh_interaction",
      mesh: "Door",
      uv: [0.1, 0.2],
    });
    handle.stop();
  });

  it("samples frame_perf on the perf interval and stops cleanly", () => {
    const { scene, onPointerObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      samplePerfMs: 2000,
      capture: { camera: false },
    }).start(ctx)!;

    vi.advanceTimersByTime(2000);
    expect(events.some((e) => e.type === "frame_perf")).toBe(true);
    // Spatial FPS (#145): the perf sample is tagged with the tracked camera's
    // world position (the mock camera's globalPosition), so FPS can be voxel-binned.
    const perf = events.find((e) => e.type === "frame_perf") as Record<string, unknown>;
    expect(perf.position).toEqual([1, 2, 3]);

    handle.stop();
    const before = events.length;
    onPointerObservable.trigger({ type: POINTER_TAP, event: { button: 0 }, pickInfo: null });
    vi.advanceTimersByTime(4000);
    expect(events.length).toBe(before); // no events after stop
  });

  it("suppresses idle camera_sample when the pose is unchanged", () => {
    const { scene } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      sampleCameraMs: 1000,
      capture: { perf: false },
    }).start(ctx)!;

    // Initial sample emitted; subsequent ticks with a static camera are dropped.
    expect(events.filter((e) => e.type === "camera_sample")).toHaveLength(1);
    vi.advanceTimersByTime(3000);
    expect(events.filter((e) => e.type === "camera_sample")).toHaveLength(1);

    // Move the camera → next tick emits again.
    (scene.activeCamera as unknown as { globalPosition: { x: number } }).globalPosition.x = 9;
    vi.advanceTimersByTime(1000);
    expect(events.filter((e) => e.type === "camera_sample")).toHaveLength(2);
    handle.stop();
  });

  it("keeps emitting idle camera_sample when suppression is disabled", () => {
    const { scene } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      sampleCameraMs: 1000,
      suppressIdleSamples: false,
      capture: { perf: false },
    }).start(ctx)!;

    vi.advanceTimersByTime(3000);
    expect(events.filter((e) => e.type === "camera_sample").length).toBeGreaterThanOrEqual(4);
    handle.stop();
  });

  it("keeps emitting frame_perf on a steady FPS by default", () => {
    const { scene } = makeScene();
    const engine = scene.getEngine() as unknown as { getFps: () => number };
    engine.getFps = () => 60; // perfectly steady
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      samplePerfMs: 1000,
      capture: { camera: false },
    }).start(ctx)!;

    vi.advanceTimersByTime(3000); // steady 60 fps still reports every tick
    expect(events.filter((e) => e.type === "frame_perf")).toHaveLength(3);
    handle.stop();
  });

  it("suppresses frame_perf when FPS is steady and suppression is opted in", () => {
    const { scene } = makeScene();
    const engine = scene.getEngine() as unknown as { getFps: () => number };
    let fps = 60;
    engine.getFps = () => fps;
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      samplePerfMs: 1000,
      suppressIdlePerfSamples: true,
      perfFpsThreshold: 1,
      capture: { camera: false },
    }).start(ctx)!;

    vi.advanceTimersByTime(1000); // first perf sample (baseline)
    expect(events.filter((e) => e.type === "frame_perf")).toHaveLength(1);
    vi.advanceTimersByTime(2000); // steady 60 fps → suppressed
    expect(events.filter((e) => e.type === "frame_perf")).toHaveLength(1);

    fps = 30; // big drop → emitted
    vi.advanceTimersByTime(1000);
    expect(events.filter((e) => e.type === "frame_perf")).toHaveLength(2);
    handle.stop();
  });

  it("reports jank percentiles and render resolution in frame_perf (#41, #43)", () => {
    const { scene, onBeforeRenderObservable } = makeScene();
    const engine = scene.getEngine() as unknown as {
      getDeltaTime: () => number;
      getHardwareScalingLevel: () => number;
    };
    let dt = 16;
    engine.getDeltaTime = () => dt;
    engine.getHardwareScalingLevel = () => 2; // half-res → renderScale 0.5
    const globals = globalThis as { devicePixelRatio?: number };
    const priorDpr = globals.devicePixelRatio;
    globals.devicePixelRatio = 3;
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      samplePerfMs: 1000,
      jankFrameMs: 50,
      capture: { camera: false },
    }).start(ctx)!;

    // A window of 20 frames: 18 smooth (16ms) and 2 long (80ms, 120ms).
    for (let i = 0; i < 18; i++) {
      dt = 16;
      onBeforeRenderObservable.trigger({});
    }
    dt = 80;
    onBeforeRenderObservable.trigger({});
    dt = 120;
    onBeforeRenderObservable.trigger({});
    vi.advanceTimersByTime(1000);

    const perf = events.find((e) => e.type === "frame_perf") as unknown as Record<string, number>;
    expect(perf.longFrames).toBe(2);
    expect(perf.frameTimeP95Ms).toBe(80);
    expect(perf.frameTimeP99Ms).toBe(120);
    expect(perf.renderScale).toBeCloseTo(0.5);
    expect(perf.dpr).toBe(3);

    if (priorDpr === undefined) delete globals.devicePixelRatio;
    else globals.devicePixelRatio = priorDpr;
    handle.stop();
  });

  it("emits one bucketed mesh_visibility summary per visible object per window (#37)", () => {
    const { scene, onBeforeRenderObservable } = makeScene();
    const engine = scene.getEngine() as unknown as { getDeltaTime: () => number };
    engine.getDeltaTime = () => 16;
    // Camera is at (1,2,3) looking down +z. One mesh ahead, one behind.
    (scene as unknown as { meshes: unknown[] }).meshes = [
      {
        name: "product-hero",
        isEnabled: () => true,
        getTotalVertices: () => 100,
        getBoundingInfo: () => ({
          boundingBox: {
            minimumWorld: { x: 0.5, y: 1.5, z: 13 },
            maximumWorld: { x: 1.5, y: 2.5, z: 15 },
          },
        }),
      },
      {
        name: "backdrop",
        isEnabled: () => true,
        getTotalVertices: () => 100,
        getBoundingInfo: () => ({
          boundingBox: {
            minimumWorld: { x: 0, y: 0, z: -10 },
            maximumWorld: { x: 1, y: 1, z: -8 },
          },
        }),
      },
    ];
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { meshVisibility: true, camera: false, perf: false },
      meshVisibility: { windowMs: 1000 },
    }).start(ctx)!;

    for (let i = 0; i < 10; i++) onBeforeRenderObservable.trigger({});
    vi.advanceTimersByTime(1000);

    const vis = events.filter((e) => e.type === "mesh_visibility");
    // Only the mesh in front of the camera is visible (forward half-space test).
    expect(vis).toHaveLength(1);
    expect(vis[0]).toMatchObject({ type: "mesh_visibility", mesh: "product-hero" });
    expect((vis[0] as unknown as { visibleMs: number }).visibleMs).toBe(160);
    expect((vis[0] as unknown as { centeredMs: number }).centeredMs).toBe(160);

    handle.stop();
  });

  it("rides the world AABB along once per object when boundingBox is on (#53)", () => {
    const { scene, onBeforeRenderObservable } = makeScene();
    (scene.getEngine() as unknown as { getDeltaTime: () => number }).getDeltaTime = () => 16;
    (scene as unknown as { meshes: unknown[] }).meshes = [
      {
        name: "product-hero",
        isEnabled: () => true,
        getTotalVertices: () => 100,
        getBoundingInfo: () => ({
          boundingBox: {
            minimumWorld: { x: 0.5, y: 1.5, z: 13 },
            maximumWorld: { x: 1.5, y: 2.5, z: 15 },
          },
        }),
      },
    ];
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { meshVisibility: true, camera: false, perf: false },
      meshVisibility: { windowMs: 1000, boundingBox: true },
    }).start(ctx)!;

    // First window: bounds ride along.
    for (let i = 0; i < 5; i++) onBeforeRenderObservable.trigger({});
    vi.advanceTimersByTime(1000);
    // Second window: bounds unchanged, so they are NOT re-sent.
    for (let i = 0; i < 5; i++) onBeforeRenderObservable.trigger({});
    vi.advanceTimersByTime(1000);

    const vis = events.filter((e) => e.type === "mesh_visibility") as unknown as {
      mesh: string;
      bounds?: number[];
    }[];
    expect(vis).toHaveLength(2);
    expect(vis[0]!.bounds).toEqual([0.5, 1.5, 13, 1.5, 2.5, 15]);
    expect(vis[1]!.bounds).toBeUndefined();

    handle.stop();
  });

  it("omits the AABB unless boundingBox capture is enabled (#53)", () => {
    const { scene, onBeforeRenderObservable } = makeScene();
    (scene.getEngine() as unknown as { getDeltaTime: () => number }).getDeltaTime = () => 16;
    (scene as unknown as { meshes: unknown[] }).meshes = [
      {
        name: "product-hero",
        isEnabled: () => true,
        getTotalVertices: () => 100,
        getBoundingInfo: () => ({
          boundingBox: {
            minimumWorld: { x: 0.5, y: 1.5, z: 13 },
            maximumWorld: { x: 1.5, y: 2.5, z: 15 },
          },
        }),
      },
    ];
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { meshVisibility: true, camera: false, perf: false },
      meshVisibility: { windowMs: 1000 },
    }).start(ctx)!;

    for (let i = 0; i < 5; i++) onBeforeRenderObservable.trigger({});
    vi.advanceTimersByTime(1000);

    const vis = events.filter((e) => e.type === "mesh_visibility") as unknown as {
      bounds?: number[];
    }[];
    expect(vis).toHaveLength(1);
    expect(vis[0]!.bounds).toBeUndefined();

    handle.stop();
  });

  it("does not capture mesh_visibility unless explicitly enabled (#37, ADR 0003)", () => {
    const { scene, onBeforeRenderObservable } = makeScene();
    (scene.getEngine() as unknown as { getDeltaTime: () => number }).getDeltaTime = () => 16;
    (scene as unknown as { meshes: unknown[] }).meshes = [
      {
        name: "product-hero",
        isEnabled: () => true,
        getTotalVertices: () => 100,
        getBoundingInfo: () => ({
          boundingBox: {
            minimumWorld: { x: 0.5, y: 1.5, z: 13 },
            maximumWorld: { x: 1.5, y: 2.5, z: 15 },
          },
        }),
      },
    ];
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { camera: false, perf: false } }).start(ctx)!;

    for (let i = 0; i < 10; i++) onBeforeRenderObservable.trigger({});
    vi.advanceTimersByTime(5000);
    expect(events.some((e) => e.type === "mesh_visibility")).toBe(false);
    handle.stop();
  });

  it("emits a hover_dwell summary when the pointer lingers on an object then leaves (#48)", () => {
    const { scene, onPointerObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = babylonCollector({
      scene,
      capture: { camera: false, perf: false, hoverDwell: true },
      hoverDwell: { minDwellMs: 500 },
    }).start(ctx)!;

    const { state, move } = pointerHarness(scene, onPointerObservable);
    const over = (name: string) => {
      state.under = { hit: true, pickedMesh: { name } };
      move("mouse");
    };
    // Hover onto "Cube" at T0, linger, then move onto "Sphere" at T0+800ms.
    over("Cube");
    now.value = 1800;
    over("Sphere");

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

  it("attaches texture-space uv to hover_dwell from the last hover pick (#149)", () => {
    const { scene, onPointerObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = babylonCollector({
      scene,
      capture: { camera: false, perf: false, hoverDwell: true },
      hoverDwell: { minDwellMs: 500 },
    }).start(ctx)!;

    const { state, move } = pointerHarness(scene, onPointerObservable);
    const over = (name: string, uv: { x: number; y: number }) => {
      state.under = { hit: true, pickedMesh: { name }, getTextureCoordinates: () => uv };
      move("mouse");
    };
    over("Cube", { x: 0.4, y: 0.6 });
    now.value = 1400;
    // Still on Cube — the latest UV should win.
    over("Cube", { x: 0.45, y: 0.55 });
    now.value = 1800;
    over("Sphere", { x: 0.1, y: 0.1 });

    const hovers = events.filter((e) => e.type === "hover_dwell");
    expect(hovers).toHaveLength(1);
    expect(hovers[0]).toMatchObject({ type: "hover_dwell", mesh: "Cube", uv: [0.45, 0.55] });
    handle.stop();
  });

  it("suppresses hover_dwell when the lingered object is clicked (#48)", () => {
    const { scene, onPointerObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = babylonCollector({
      scene,
      capture: { camera: false, perf: false, hoverDwell: true },
      hoverDwell: { minDwellMs: 500 },
    }).start(ctx)!;

    const { state, move } = pointerHarness(scene, onPointerObservable);
    const cube = { hit: true, pickedMesh: { name: "Cube" } };
    state.under = cube;
    move();
    now.value = 1800;
    // A click on the hovered object marks it as an action, not hesitation.
    onPointerObservable.trigger({ type: POINTER_TAP, event: { button: 0 }, pickInfo: cube });
    now.value = 2000;
    state.under = { hit: false };
    move();

    expect(events.some((e) => e.type === "hover_dwell")).toBe(false);
    handle.stop();
  });

  it("drops hover episodes shorter than minDwellMs (#48)", () => {
    const { scene, onPointerObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = babylonCollector({
      scene,
      capture: { camera: false, perf: false, hoverDwell: true },
      hoverDwell: { minDwellMs: 500 },
    }).start(ctx)!;

    const { state, move } = pointerHarness(scene, onPointerObservable);
    state.under = { hit: true, pickedMesh: { name: "Cube" } };
    move();
    now.value = 1200; // only 200ms < 500ms threshold
    state.under = { hit: true, pickedMesh: { name: "Sphere" } };
    move();

    expect(events.some((e) => e.type === "hover_dwell")).toBe(false);
    handle.stop();
  });

  it("bounds hover picks to one per pickIntervalMs and resolves a resting pointer next frame (#404)", () => {
    const { scene, onPointerObservable, onBeforeRenderObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = babylonCollector({
      scene,
      // pointer_move off: hover is the only reason to pick.
      capture: { camera: false, perf: false, pointerMove: false, hoverDwell: true },
      hoverDwell: { minDwellMs: 500, pickIntervalMs: 100 },
    }).start(ctx)!;
    const { state, pick, move } = pointerHarness(scene, onPointerObservable);

    // 30 moves 10 ms apart over Cube: one pick per 100 ms window, not one per move.
    state.under = { hit: true, pickedMesh: { name: "Cube" } };
    for (let i = 0; i < 30; i++) {
      move("mouse");
      now.value += 10;
    }
    expect(pick).toHaveBeenCalledTimes(3);
    expect(state.lazyPickReads).toBe(0);

    // The pointer slides onto Sphere with a move the interval skips, then rests:
    // no further moves arrive, so the pending pick must run on a later frame.
    now.value = 1300;
    move("mouse"); // picked (Cube)
    now.value = 1350;
    state.under = { hit: true, pickedMesh: { name: "Sphere" } };
    move("mouse"); // within the interval → pending, not picked
    expect(pick).toHaveBeenCalledTimes(4);
    onBeforeRenderObservable.trigger({}); // 1350: interval not yet elapsed
    expect(pick).toHaveBeenCalledTimes(4);
    now.value = 1400;
    onBeforeRenderObservable.trigger({}); // pending pick runs → Sphere
    expect(pick).toHaveBeenCalledTimes(5);
    onBeforeRenderObservable.trigger({}); // nothing pending → no pick
    expect(pick).toHaveBeenCalledTimes(5);

    // Cube's episode (1000 → 1400) closed when Sphere was picked, under the
    // 500 ms threshold, so it is not reported.
    expect(events.some((e) => e.type === "hover_dwell")).toBe(false);
    now.value = 2100;
    handle.stop(); // flushes the resting Sphere episode, timed from the move at 1350
    const hovers = events.filter((e) => e.type === "hover_dwell");
    expect(hovers).toHaveLength(1);
    expect(hovers[0]).toMatchObject({ mesh: "Sphere", dwellMs: 750, source: "mouse" });
  });

  describe("hover moves that wait for the pick interval (#416)", () => {
    /** Hover capture over Cube, with Sphere under the left half of the canvas. */
    function start(names: { left?: string; right?: string }) {
      const { scene, onPointerObservable, onBeforeRenderObservable } = makeScene();
      const now = { value: 1000 };
      const { ctx, events } = makeCtx(now);
      const handle = babylonCollector({
        scene,
        capture: { camera: false, perf: false, pointerMove: false, hoverDwell: true },
        hoverDwell: { minDwellMs: 500, pickIntervalMs: 100 },
      }).start(ctx)!;
      const { pick, move } = pointerHarness(scene, onPointerObservable);
      const pickAt = (x: number) => {
        const name = x < 400 ? names.left : names.right;
        return name ? { hit: true, pickedMesh: { name } } : { hit: false };
      };
      pick.mockImplementation((x) => pickAt(x as number));
      const point = scene as unknown as { pointerX: number };
      return {
        now,
        names,
        handle,
        move(x = 500) {
          point.pointerX = x;
          move("mouse");
        },
        /** A press or click where the pointer is; Babylon supplies its pick. */
        act: (type: number, pickInfo: unknown = pickAt(point.pointerX)) =>
          onPointerObservable.trigger({
            type,
            event: { pointerType: "mouse", button: 0 },
            pickInfo,
          }),
        frame: () => onBeforeRenderObservable.trigger({}),
        hovers: () => events.filter((e) => e.type === "hover_dwell"),
      };
    }

    it("times the episode from the move, not from the later pick", () => {
      const h = start({ right: "Cube" });
      h.move(100); // 1000: picked (nothing)
      h.now.value = 1001;
      h.move(); // onto Cube: pending
      h.now.value = 1100;
      h.frame();
      h.now.value = 1591;
      h.move(100); // leaves after 590 ms
      expect(h.hovers()).toMatchObject([{ mesh: "Cube", dwellMs: 590 }]);
      h.handle.stop();
    });

    // A hidden tab renders no frames, so the move off a mesh can wait for minutes.
    for (const [next, act] of [
      ["the next frame", (h: ReturnType<typeof start>) => h.frame()],
      ["a move back onto the mesh", (h: ReturnType<typeof start>) => h.move()],
      ["stop()", (h: ReturnType<typeof start>) => h.handle.stop()],
    ] as const) {
      it(`does not count time without frames as dwell, ended by ${next}`, () => {
        const h = start({ right: "Cube" });
        h.move(); // 1000: picked (Cube)
        h.now.value = 1050;
        h.move(100); // leaves Cube: pending, and no frame renders
        h.now.value = 601_050;
        act(h);
        h.now.value += 100;
        h.handle.stop();
        expect(h.hovers()).toEqual([]);
      });
    }

    for (const [action, type] of [
      ["press", POINTER_DOWN],
      ["click", POINTER_TAP],
    ] as const) {
      it(`counts a ${action} as acting on a mesh whose move was still pending`, () => {
        const h = start({ left: "Sphere", right: "Cube" });
        h.move(100); // 1000: picked (Sphere)
        h.now.value = 1050;
        h.move(); // onto Cube: pending
        h.act(type);
        h.now.value = 1100;
        h.frame();
        h.now.value = 2000;
        h.handle.stop();
        expect(h.hovers()).toEqual([]);
      });
    }

    // With `scene.skipPointerDownPicking` Babylon hands the press an empty pick.
    it("does not take a press without a pick for leaving the mesh", () => {
      const h = start({ right: "Cube" });
      h.move(); // 1000: picked (Cube)
      h.now.value = 3000;
      h.move(); // 3000: picked (Cube)
      h.now.value = 3050;
      h.move(501); // still on Cube: pending
      h.act(POINTER_DOWN, { hit: false });
      h.now.value = 3090;
      h.act(POINTER_TAP);
      h.handle.stop();
      expect(h.hovers()).toEqual([]);
    });
  });

  it("respects hoverMeshAllowlist on the connector's own hover pick (#48)", () => {
    const { scene, onPointerObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = babylonCollector({
      scene,
      capture: { camera: false, perf: false, hoverDwell: true },
      hoverDwell: { minDwellMs: 500, meshes: ["Exhibit"] },
    }).start(ctx)!;
    const { state, move } = pointerHarness(scene, onPointerObservable);

    state.under = { hit: true, pickedMesh: { name: "Wall" } };
    move();
    now.value = 2000;
    state.under = { hit: true, pickedMesh: { name: "Exhibit" } };
    move();
    now.value = 3000;
    state.under = { hit: false };
    move();

    const hovers = events.filter((e) => e.type === "hover_dwell");
    expect(hovers).toHaveLength(1);
    expect(hovers[0]).toMatchObject({ mesh: "Exhibit", dwellMs: 1000 });
    handle.stop();
  });

  it("does not capture hover_dwell unless explicitly enabled (#48, ADR 0003)", () => {
    const { scene, onPointerObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = babylonCollector({ scene, capture: { camera: false, perf: false } }).start(ctx)!;
    const { state, move } = pointerHarness(scene, onPointerObservable);

    state.under = { hit: true, pickedMesh: { name: "Cube" } };
    move();
    now.value = 3000;
    state.under = { hit: false };
    move();

    expect(events.some((e) => e.type === "hover_dwell")).toBe(false);
    handle.stop();
  });
});

describe("babylonCollector sampling profile (ADR 0012)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("throttles pointer_move at the configured Hz rate", () => {
    const { scene, onPointerObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    // 10 Hz → one sample per 100 ms.
    const handle = babylonCollector({ scene, sampling: { pointerMove: 10 } }).start(ctx)!;

    const move = { type: POINTER_MOVE, event: {}, pickInfo: null };
    onPointerObservable.trigger(move);
    now.value = 1050; // within 100 ms → dropped
    onPointerObservable.trigger(move);
    now.value = 1100; // at the 100 ms boundary → emitted
    onPointerObservable.trigger(move);

    expect(events.filter((e) => e.type === "pointer_move")).toHaveLength(2);
    handle.stop();
  });

  it("captures camera_sample every render tick when set to 'frame'", () => {
    const { scene, onBeforeRenderObservable } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      suppressIdleSamples: false,
      sampling: { camera: "frame" },
      capture: { perf: false },
    }).start(ctx)!;

    // Initial baseline sample, then one per render tick — no timer involved.
    expect(events.filter((e) => e.type === "camera_sample")).toHaveLength(1);
    onBeforeRenderObservable.trigger({});
    onBeforeRenderObservable.trigger({});
    expect(events.filter((e) => e.type === "camera_sample")).toHaveLength(3);

    handle.stop();
    onBeforeRenderObservable.trigger({});
    expect(events.filter((e) => e.type === "camera_sample")).toHaveLength(3); // detached on stop
  });

  it("does not capture a channel whose sampling rate is 0 (off)", () => {
    const { scene } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, sampling: { camera: 0, perf: 0 } }).start(ctx)!;

    vi.advanceTimersByTime(5000);
    expect(events.some((e) => e.type === "camera_sample")).toBe(false);
    expect(events.some((e) => e.type === "frame_perf")).toBe(false);
    handle.stop();
  });

  it("never throttles discrete clicks regardless of the dial", () => {
    const { scene, onPointerObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = babylonCollector({ scene, sampling: { pointerMove: 1 } }).start(ctx)!;

    const tap = { type: POINTER_TAP, event: { button: 0 }, pickInfo: null };
    onPointerObservable.trigger(tap);
    onPointerObservable.trigger(tap); // same instant — discrete, so still captured
    expect(events.filter((e) => e.type === "pointer_click")).toHaveLength(2);
    handle.stop();
  });

  it("emits context_lost / context_restored from the engine observables", () => {
    const { scene, engine } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

    (engine.onContextLostObservable as FakeObservable<unknown>).trigger({});
    (engine.onContextRestoredObservable as FakeObservable<unknown>).trigger({});

    expect(events.filter((e) => e.type === "context_lost")).toHaveLength(1);
    expect(events.filter((e) => e.type === "context_restored")).toHaveLength(1);

    handle.stop();
    // Detached on stop — no further events.
    (engine.onContextLostObservable as FakeObservable<unknown>).trigger({});
    expect(events.filter((e) => e.type === "context_lost")).toHaveLength(1);
  });

  it("does not subscribe to context loss when the channel is disabled", () => {
    const { scene, engine } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { contextLoss: false } }).start(ctx)!;

    (engine.onContextLostObservable as FakeObservable<unknown>).trigger({});
    expect(events.some((e) => e.type === "context_lost")).toBe(false);
    handle.stop();
  });
});

describe("babylonCollector — WebGPU device.lost → graphics_diagnostic (#20)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /**
   * A WebGPU scene whose engine `_device.lost` promise resolves on `lose(...)`.
   * Pass `deferDevice: true` to start with `_device` undefined (mirrors Babylon's
   * async `initAsync`) and attach it later via the returned `provideDevice()`.
   */
  function makeWebGpuScene(opts: { deferDevice?: boolean } = {}) {
    let resolveLost!: (info: { reason?: string; message?: string }) => void;
    const lost = new Promise<{ reason?: string; message?: string }>((r) => {
      resolveLost = r;
    });
    const engine: Record<string, unknown> = {
      getFps: () => 60,
      getRenderWidth: () => 800,
      getRenderHeight: () => 600,
      isWebGPU: true,
      getAspectRatio: () => 800 / 600,
      onContextLostObservable: new FakeObservable<unknown>(),
      onContextRestoredObservable: new FakeObservable<unknown>(),
      onBeforeShaderCompilationObservable: new FakeObservable<unknown>(),
      onAfterShaderCompilationObservable: new FakeObservable<unknown>(),
      _device: opts.deferDevice ? undefined : { lost },
    };
    const scene = {
      activeCamera: {
        globalPosition: { x: 0, y: 0, z: 0 },
        getForwardRay: () => ({ direction: { x: 0, y: 0, z: 1 } }),
        getTarget: () => ({ x: 0, y: 0, z: 0 }),
      },
      pointerX: 0,
      pointerY: 0,
      onPointerObservable: new FakeObservable<unknown>(),
      onKeyboardObservable: new FakeObservable<unknown>(),
      onBeforeRenderObservable: new FakeObservable<unknown>(),
      getEngine: () => engine,
    };
    return {
      scene: scene as unknown as Scene,
      provideDevice: () => {
        engine._device = { lost };
      },
      lose: async (info: { reason?: string; message?: string }) => {
        resolveLost(info);
        await Promise.resolve();
        await Promise.resolve();
      },
    };
  }

  it("emits nothing when captureGraphicsDiagnostics is off", async () => {
    const { scene, lose } = makeWebGpuScene();
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: false });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;

    await lose({ reason: "unknown", message: "boom" });
    expect(events.some((e) => e.type === "graphics_diagnostic")).toBe(false);
    handle.stop();
  });

  it("emits exactly one fatal device-lost diagnostic when enabled", async () => {
    const { scene, lose } = makeWebGpuScene();
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: true });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;

    await lose({ reason: "unknown", message: "device removed" });

    const diags = events.filter((e) => e.type === "graphics_diagnostic");
    expect(diags).toHaveLength(1);
    expect(diags[0]).toEqual({
      type: "graphics_diagnostic",
      severity: "fatal",
      category: "device-lost",
      backend: "webgpu",
      message: "device removed",
    });
    handle.stop();
  });

  it("maps reason 'destroyed' to info severity", async () => {
    const { scene, lose } = makeWebGpuScene();
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: true });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;

    await lose({ reason: "destroyed" });

    const diags = events.filter((e) => e.type === "graphics_diagnostic");
    expect(diags).toHaveLength(1);
    expect(diags[0]).toMatchObject({
      severity: "info",
      category: "device-lost",
      backend: "webgpu",
    });
    handle.stop();
  });

  it("does not emit after the collector has stopped", async () => {
    const { scene, lose } = makeWebGpuScene();
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: true });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;

    handle.stop();
    await lose({ reason: "unknown" });
    expect(events.some((e) => e.type === "graphics_diagnostic")).toBe(false);
  });

  it("wires device.lost even when the device initializes asynchronously after start()", async () => {
    const { scene, provideDevice, lose } = makeWebGpuScene({ deferDevice: true });
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: true });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;

    // Device not ready yet at start() — the loss must not be missed.
    expect(events.some((e) => e.type === "graphics_diagnostic")).toBe(false);

    provideDevice();
    await vi.advanceTimersByTimeAsync(300);
    await lose({ reason: "unknown", message: "late device removed" });

    const diags = events.filter((e) => e.type === "graphics_diagnostic");
    expect(diags).toHaveLength(1);
    expect(diags[0]).toMatchObject({
      severity: "fatal",
      category: "device-lost",
      backend: "webgpu",
    });
    handle.stop();
  });

  it("never wires device.lost if the collector is stopped before the device appears", async () => {
    const { scene, provideDevice, lose } = makeWebGpuScene({ deferDevice: true });
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: true });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;

    // Tear down before the async WebGPU device ever initializes.
    handle.stop();
    provideDevice();
    await vi.advanceTimersByTimeAsync(2000);
    await lose({ reason: "unknown", message: "too late" });

    expect(events.some((e) => e.type === "graphics_diagnostic")).toBe(false);
  });

  it("is a no-op on a WebGL engine (no device-lost concept)", async () => {
    const { scene, engine } = makeScene(); // WebGL engine, no `_device`
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: true });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;

    // Even a WebGL context loss does not produce a graphics_diagnostic.
    (engine.onContextLostObservable as FakeObservable<unknown>).trigger({});
    await Promise.resolve();
    expect(events.some((e) => e.type === "graphics_diagnostic")).toBe(false);
    handle.stop();
  });
});

describe("babylonCollector — WebGPU uncapturederror rollup → graphics_diagnostic (#19)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** WebGPU scene whose engine `_device` is also an error EventTarget. */
  function makeWebGpuErrorScene() {
    let handler: ((e: { error?: unknown }) => void) | undefined;
    const engine: Record<string, unknown> = {
      getFps: () => 60,
      getRenderWidth: () => 800,
      getRenderHeight: () => 600,
      isWebGPU: true,
      getAspectRatio: () => 800 / 600,
      onContextLostObservable: new FakeObservable<unknown>(),
      onContextRestoredObservable: new FakeObservable<unknown>(),
      _device: {
        lost: new Promise(() => {}),
        addEventListener: (_t: string, h: (e: { error?: unknown }) => void) => (handler = h),
        removeEventListener: () => (handler = undefined),
      },
    };
    const scene = {
      activeCamera: {
        globalPosition: { x: 0, y: 0, z: 0 },
        getForwardRay: () => ({ direction: { x: 0, y: 0, z: 1 } }),
        getTarget: () => ({ x: 0, y: 0, z: 0 }),
      },
      pointerX: 0,
      pointerY: 0,
      onPointerObservable: new FakeObservable<unknown>(),
      onKeyboardObservable: new FakeObservable<unknown>(),
      onBeforeRenderObservable: new FakeObservable<unknown>(),
      getEngine: () => engine,
    };
    return {
      scene: scene as unknown as Scene,
      fire: (error: unknown) => handler?.({ error }),
    };
  }

  it("collapses a burst into one rollup on stop, not N events", () => {
    const { scene, fire } = makeWebGpuErrorScene();
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: true });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;
    for (let i = 0; i < 30; i++)
      fire({ message: `e${i}`, constructor: { name: "GPUValidationError" } });
    handle.stop();
    const diags = events.filter((e) => e.type === "graphics_diagnostic");
    expect(diags).toHaveLength(1);
    expect(diags[0]).toMatchObject({
      category: "validation",
      count: 30,
      backend: "webgpu",
      message: "e0",
    });
  });

  it("emits nothing when the flag is off", () => {
    const { scene, fire } = makeWebGpuErrorScene();
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: false });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;
    fire({ message: "x", constructor: { name: "GPUValidationError" } });
    handle.stop();
    expect(events.some((e) => e.type === "graphics_diagnostic")).toBe(false);
  });
});

describe("babylonCollector — context-creation failure → graphics_diagnostic (#18)", () => {
  /** A WebGL engine that failed to obtain a context (webGLVersion 0). */
  function makeFailedScene() {
    const { scene, engine } = makeScene();
    (engine as { webGLVersion: number }).webGLVersion = 0;
    return { scene, engine };
  }

  it("emits nothing when captureGraphicsDiagnostics is off", () => {
    const { scene } = makeFailedScene();
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: false });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;
    expect(events.some((e) => e.type === "graphics_diagnostic")).toBe(false);
    handle.stop();
  });

  it("emits exactly one fatal context-loss marker when the GL context is missing", () => {
    const { scene } = makeFailedScene();
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: true });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;

    const diags = events.filter((e) => e.type === "graphics_diagnostic");
    expect(diags).toHaveLength(1);
    expect(diags[0]).toEqual({
      type: "graphics_diagnostic",
      severity: "fatal",
      category: "context-loss",
      backend: "unknown",
    });
    handle.stop();
  });

  it("does not fire on a healthy WebGL engine", () => {
    const { scene } = makeScene();
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: true });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;
    expect(events.some((e) => e.type === "graphics_diagnostic")).toBe(false);
    handle.stop();
  });
});

describe("babylonCollector — scene actors / node_transform (ADR 0027 Tier 1)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function makeNode(over: Record<string, unknown> = {}) {
    return {
      computeWorldMatrix: vi.fn(),
      absolutePosition: { x: 1, y: 2, z: 3 },
      absoluteRotationQuaternion: { x: 0, y: 0, z: 0, w: 1 },
      absoluteScaling: { x: 1, y: 1, z: 1 },
      ...over,
    } as unknown as TransformNode;
  }

  it("emits a node_transform with the world transform for a declared, sampled actor", () => {
    const { scene } = makeScene();
    const node = makeNode();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { door: node },
      sampling: { nodes: { door: 10 } },
    }).start(ctx)!;

    const nt = events.find((e) => e.type === "node_transform");
    expect(nt).toMatchObject({
      type: "node_transform",
      nodeId: "door",
      position: [1, 2, 3],
      rotation: [0, 0, 0, 1],
    });
    // Identity scale is omitted from the wire.
    expect((nt as Record<string, unknown>).scale).toBeUndefined();
    expect(node.computeWorldMatrix).toHaveBeenCalled();
    handle.stop();
  });

  it("includes scale only when it differs from identity", () => {
    const { scene } = makeScene();
    const node = makeNode({ absoluteScaling: { x: 2, y: 2, z: 2 } });
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { lift: node },
      sampling: { nodes: { lift: 10 } },
    }).start(ctx)!;

    expect(events.find((e) => e.type === "node_transform")).toMatchObject({
      nodeId: "lift",
      scale: [2, 2, 2],
    });
    handle.stop();
  });

  it("does not capture an actor that has no sampling.nodes rate (default OFF)", () => {
    const { scene } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { door: makeNode() },
    }).start(ctx)!;

    vi.advanceTimersByTime(5000);
    expect(events.some((e) => e.type === "node_transform")).toBe(false);
    handle.stop();
  });

  it("warns and ignores a sampling.nodes id with no matching actor", () => {
    const { scene } = makeScene();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      sampling: { nodes: { ghost: 10 } },
    }).start(ctx)!;

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ghost"));
    expect(events.some((e) => e.type === "node_transform")).toBe(false);
    handle.stop();
    warn.mockRestore();
  });

  it("resolves a string actor by mesh name then transform-node name", () => {
    const { scene } = makeScene();
    const node = makeNode();
    (scene as unknown as { getMeshByName: (n: string) => unknown }).getMeshByName = (n) =>
      n === "npc" ? node : null;
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { npc: "npc" },
      sampling: { nodes: { npc: 10 } },
    }).start(ctx)!;

    expect(events.find((e) => e.type === "node_transform")).toMatchObject({ nodeId: "npc" });
    handle.stop();
  });

  it("resolves a function actor lazily and skips ticks while it returns null", () => {
    const { scene, onBeforeRenderObservable } = makeScene();
    let node: ReturnType<typeof makeNode> | null = null;
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { spawned: () => node },
      sampling: { nodes: { spawned: "frame" } },
    }).start(ctx)!;

    // Not yet in the scene → no emit on the initial sample or first ticks.
    onBeforeRenderObservable.trigger({});
    expect(events.some((e) => e.type === "node_transform")).toBe(false);

    node = makeNode();
    onBeforeRenderObservable.trigger({});
    expect(events.filter((e) => e.type === "node_transform")).toHaveLength(1);
    handle.stop();
  });

  it("suppresses idle samples when the transform is unchanged", () => {
    const { scene } = makeScene();
    const node = makeNode();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { door: node },
      sampling: { nodes: { door: 10 } }, // 100 ms interval
    }).start(ctx)!;

    expect(events.filter((e) => e.type === "node_transform")).toHaveLength(1);
    vi.advanceTimersByTime(300); // 3 ticks, transform unchanged
    expect(events.filter((e) => e.type === "node_transform")).toHaveLength(1);

    Object.assign(node, { absolutePosition: { x: 9, y: 9, z: 9 } });
    vi.advanceTimersByTime(100);
    expect(events.filter((e) => e.type === "node_transform")).toHaveLength(2);
    handle.stop();
  });

  it("captures a subtree with childPath when include is set (ADR 0033)", () => {
    const { scene } = makeScene();
    const hand = makeNode({
      name: "Hand",
      absolutePosition: { x: 4, y: 0, z: 0 },
      getChildren: () => [],
    });
    const body = makeNode({
      name: "Body",
      absolutePosition: { x: 0, y: 5, z: 0 },
      getChildren: () => [hand],
    });
    const rig = makeNode({ name: "rig", getChildren: () => [body] });
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { rig },
      sampling: { nodes: { rig: { hz: 10, include: "*" } } },
    }).start(ctx)!;

    const nts = events.filter((e) => e.type === "node_transform") as Array<Record<string, unknown>>;
    expect(nts).toHaveLength(3); // root + Body + Body/Hand
    expect(nts[0]).toMatchObject({ nodeId: "rig", position: [1, 2, 3] });
    expect(nts[0]!.childPath).toBeUndefined();
    expect(nts.find((e) => e.childPath === "Body")).toMatchObject({ position: [0, 5, 0] });
    expect(nts.find((e) => e.childPath === "Body/Hand")).toMatchObject({ position: [4, 0, 0] });
    handle.stop();
  });

  it("subtree capture honors maxNodes truncation (ADR 0033)", () => {
    const { scene } = makeScene();
    const children = Array.from({ length: 5 }, (_, i) =>
      makeNode({ name: `c${i}`, absolutePosition: { x: i, y: 0, z: 0 }, getChildren: () => [] }),
    );
    const rig = makeNode({ name: "rig", getChildren: () => children });
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { rig },
      sampling: { nodes: { rig: { hz: 10, include: "*", maxNodes: 2 } } },
    }).start(ctx)!;

    const childNts = (
      events.filter((e) => e.type === "node_transform") as Array<Record<string, unknown>>
    ).filter((e) => e.childPath !== undefined);
    expect(childNts).toHaveLength(2); // capped at maxNodes
    handle.stop();
  });

  it("refuses to capture a node that is a camera (events live once)", () => {
    const { scene } = makeScene();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cam = makeNode({ getClassName: () => "ArcRotateCamera" });
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { cam },
      sampling: { nodes: { cam: 10 } },
    }).start(ctx)!;

    expect(events.some((e) => e.type === "node_transform")).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("camera"));
    handle.stop();
    warn.mockRestore();
  });

  it("detaches node sampling on stop()", () => {
    const { scene, onBeforeRenderObservable } = makeScene();
    const node = makeNode();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      suppressIdleSamples: false,
      capture: { perf: false, camera: false },
      actors: { door: node },
      sampling: { nodes: { door: "frame" } },
    }).start(ctx)!;

    onBeforeRenderObservable.trigger({});
    const before = events.filter((e) => e.type === "node_transform").length;
    handle.stop();
    onBeforeRenderObservable.trigger({});
    expect(events.filter((e) => e.type === "node_transform")).toHaveLength(before);
  });
});

describe("babylonCollector — skeleton bones / node_transform (ADR 0027 Tier 2)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A column-major Babylon local matrix: translation + uniform scale, identity rotation. */
  function localMatrix(tx: number, ty: number, tz: number, scale = 1): number[] {
    // prettier-ignore
    return [scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, scale, 0, tx, ty, tz, 1];
  }

  function makeBone(name: string, m: number[]) {
    return { name, getLocalMatrix: vi.fn(() => ({ m })) };
  }

  /** A skinned node carrying a skeleton with the given bones (Tier-2 source). */
  function makeSkinned(bones: Array<ReturnType<typeof makeBone>>) {
    return { skeleton: { bones } } as unknown as AbstractMesh;
  }

  it("emits a Tier-2 node_transform (boneId + skeleton-local pose) for an allowlisted bone", () => {
    const { scene } = makeScene();
    const hand = makeBone("RightHand", localMatrix(1, 2, 3));
    const node = makeSkinned([makeBone("Hips", localMatrix(0, 0, 0)), hand]);
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { guard: node },
      sampling: { bones: { guard: { include: ["RightHand"], hz: 30 } } },
    }).start(ctx)!;

    const nt = events.find((e) => e.type === "node_transform");
    expect(nt).toMatchObject({
      type: "node_transform",
      nodeId: "guard",
      boneId: "RightHand",
      position: [1, 2, 3],
      rotation: [0, 0, 0, 1],
    });
    // Identity scale stays off the wire; only the allowlisted bone is captured.
    expect((nt as Record<string, unknown>).scale).toBeUndefined();
    expect(events.filter((e) => e.type === "node_transform")).toHaveLength(1);
    expect(hand.getLocalMatrix).toHaveBeenCalled();
    handle.stop();
  });

  it("decodes rotation and scale from the bone's local matrix", () => {
    const { scene } = makeScene();
    // RotZ(180°) (column-major, diagonal) with uniform scale 2 → quat [0,0,1,0], scale [2,2,2].
    // prettier-ignore
    const rotZ180Scaled = [-2, 0, 0, 0, 0, -2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1];
    const head = makeBone("Head", rotZ180Scaled);
    const node = makeSkinned([head]);
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { guard: node },
      sampling: { bones: { guard: { include: ["Head"], hz: 30 } } },
    }).start(ctx)!;

    const nt = events.find((e) => e.type === "node_transform") as Record<string, unknown>;
    const rot = nt.rotation as number[];
    expect(rot[0]).toBeCloseTo(0, 5);
    expect(rot[1]).toBeCloseTo(0, 5);
    expect(rot[2]).toBeCloseTo(1, 5);
    expect(rot[3]).toBeCloseTo(0, 5);
    expect(nt.scale as number[]).toEqual([2, 2, 2]);
    handle.stop();
  });

  it('captures every named bone for the explicit "*" wildcard', () => {
    const { scene } = makeScene();
    const node = makeSkinned([
      makeBone("Hips", localMatrix(0, 0, 0)),
      makeBone("Spine", localMatrix(0, 1, 0)),
      makeBone("Head", localMatrix(0, 2, 0)),
    ]);
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { guard: node },
      sampling: { bones: { guard: { include: "*", hz: 30 } } },
    }).start(ctx)!;

    const bones = events
      .filter((e) => e.type === "node_transform")
      .map((e) => (e as Record<string, unknown>).boneId);
    expect(bones).toEqual(["Hips", "Spine", "Head"]);
    handle.stop();
  });

  it("does not capture bones without a sampling.bones entry (default OFF)", () => {
    const { scene } = makeScene();
    const node = makeSkinned([makeBone("Hips", localMatrix(0, 0, 0))]);
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { guard: node },
    }).start(ctx)!;

    vi.advanceTimersByTime(5000);
    expect(events.some((e) => e.type === "node_transform")).toBe(false);
    handle.stop();
  });

  it("warns and ignores a sampling.bones id with no matching actor", () => {
    const { scene } = makeScene();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      sampling: { bones: { ghost: { include: ["Hips"], hz: 30 } } },
    }).start(ctx)!;

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ghost"));
    expect(events.some((e) => e.type === "node_transform")).toBe(false);
    handle.stop();
    warn.mockRestore();
  });

  it("warns once when the resolved actor has no matching skeleton bones", () => {
    const { scene } = makeScene();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const node = makeSkinned([makeBone("Hips", localMatrix(0, 0, 0))]);
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { guard: node },
      sampling: { bones: { guard: { include: ["NoSuchBone"], hz: 30 } } },
    }).start(ctx)!;

    expect(events.some((e) => e.type === "node_transform")).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("skeleton bones"));
    handle.stop();
    warn.mockRestore();
  });

  it("suppresses idle bone samples until a bone's local pose changes", () => {
    const { scene } = makeScene();
    let m = localMatrix(0, 0, 0);
    const bone = { name: "Hips", getLocalMatrix: () => ({ m }) };
    const node = { skeleton: { bones: [bone] } } as unknown as AbstractMesh;
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false },
      actors: { guard: node },
      sampling: { bones: { guard: { include: ["Hips"], hz: 10 } } }, // 100 ms interval
    }).start(ctx)!;

    expect(events.filter((e) => e.type === "node_transform")).toHaveLength(1);
    vi.advanceTimersByTime(300); // 3 ticks, pose unchanged
    expect(events.filter((e) => e.type === "node_transform")).toHaveLength(1);

    m = localMatrix(5, 0, 0); // pose moves → next tick emits
    vi.advanceTimersByTime(100);
    expect(events.filter((e) => e.type === "node_transform")).toHaveLength(2);
    handle.stop();
  });

  it("respects capture.bones = false even when sampling.bones is configured", () => {
    const { scene } = makeScene();
    const node = makeSkinned([makeBone("Hips", localMatrix(0, 0, 0))]);
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, camera: false, bones: false },
      actors: { guard: node },
      sampling: { bones: { guard: { include: ["Hips"], hz: 30 } } },
    }).start(ctx)!;

    vi.advanceTimersByTime(5000);
    expect(events.some((e) => e.type === "node_transform")).toBe(false);
    handle.stop();
  });
});

describe("babylonCollector — compile stalls (#42)", () => {
  it("times a shader-compilation span and emits one compile_stall (on by default)", () => {
    const now = { value: 1000 };
    const { scene, engine } = makeScene();
    const { ctx, events } = makeCtx(now);
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

    const before = engine.onBeforeShaderCompilationObservable as FakeObservable<unknown>;
    const after = engine.onAfterShaderCompilationObservable as FakeObservable<unknown>;
    before.trigger({});
    now.value = 1018; // 18ms of main-thread compile
    after.trigger({});

    const stalls = events.filter((e) => e.type === "compile_stall");
    expect(stalls).toHaveLength(1);
    expect(stalls[0]).toMatchObject({ type: "compile_stall", durationMs: 18, phase: "shader" });

    handle.stop();
    // Detached on stop — no further events.
    before.trigger({});
    after.trigger({});
    expect(events.filter((e) => e.type === "compile_stall")).toHaveLength(1);
  });

  it("emits a single stall for nested compilation spans (outermost wins)", () => {
    const now = { value: 1000 };
    const { scene, engine } = makeScene();
    const { ctx, events } = makeCtx(now);
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;

    const before = engine.onBeforeShaderCompilationObservable as FakeObservable<unknown>;
    const after = engine.onAfterShaderCompilationObservable as FakeObservable<unknown>;
    before.trigger({}); // outer start @1000
    now.value = 1005;
    before.trigger({}); // nested start (ignored for timing)
    now.value = 1010;
    after.trigger({}); // nested end (depth still > 0, no emit)
    now.value = 1030;
    after.trigger({}); // outer end -> emit 30ms

    const stalls = events.filter((e) => e.type === "compile_stall");
    expect(stalls).toHaveLength(1);
    expect(stalls[0]).toMatchObject({ durationMs: 30, phase: "shader" });
    handle.stop();
  });

  it("does not subscribe when the channel is disabled", () => {
    const { scene, engine } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { compileStall: false } }).start(ctx)!;

    (engine.onBeforeShaderCompilationObservable as FakeObservable<unknown>).trigger({});
    (engine.onAfterShaderCompilationObservable as FakeObservable<unknown>).trigger({});
    expect(events.some((e) => e.type === "compile_stall")).toBe(false);
    handle.stop();
  });
});

describe("babylonCollector — resource samples (#44)", () => {
  beforeEach(() => vi.useFakeTimers());

  it("does not sample by default (opt-in)", () => {
    const { scene } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({ scene, capture: { perf: false } }).start(ctx)!;
    vi.advanceTimersByTime(60_000);
    expect(events.some((e) => e.type === "resource_sample")).toBe(false);
    handle.stop();
  });

  it("emits a low-rate footprint sample with triangles and vertices when enabled", () => {
    const { scene } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, resourceSample: true },
      resourceSample: { intervalMs: 1000 },
    }).start(ctx)!;

    vi.advanceTimersByTime(1000);
    const samples = events.filter((e) => e.type === "resource_sample");
    expect(samples).toHaveLength(1);
    // 360k active indices / 3 = 120k triangles; vertices passed through.
    expect(samples[0]).toMatchObject({
      type: "resource_sample",
      triangles: 120_000,
      vertices: 90_000,
    });

    handle.stop();
    // Detached on stop — the timer no longer fires.
    vi.advanceTimersByTime(5000);
    expect(events.filter((e) => e.type === "resource_sample")).toHaveLength(1);
  });

  it("omits metrics that aren't measurable (no heap outside Chromium)", () => {
    const { scene } = makeScene();
    const { ctx, events } = makeCtx();
    const handle = babylonCollector({
      scene,
      capture: { perf: false, resourceSample: true },
      resourceSample: { intervalMs: 1000 },
    }).start(ctx)!;

    vi.advanceTimersByTime(1000);
    const sample = events.find((e) => e.type === "resource_sample") as
      Record<string, unknown> | undefined;
    expect(sample).toBeDefined();
    // performance.memory is Chromium-only and absent under the test runtime.
    expect(sample).not.toHaveProperty("jsHeapBytes");
    expect(sample).not.toHaveProperty("textureBytes");
    handle.stop();
  });
});

describe("babylonCollector — shader-compile + getError → graphics_diagnostic (#17)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function makeWebGlScene() {
    const engine = {
      ...makeEngine(),
      _gl: {
        COMPILE_STATUS: 0x8b81,
        LINK_STATUS: 0x8b82,
        compileShader: (_shader: object) => {},
        linkProgram: (_program: object) => {},
        getShaderParameter: () => true,
        getProgramParameter: () => false, // link fails
        getShaderInfoLog: () => "ERROR",
        getProgramInfoLog: () => "LINK FAIL",
        getShaderSource: () => "void main(){}",
        getError: () => 0,
      },
    };
    const scene = {
      activeCamera: {
        globalPosition: { x: 0, y: 0, z: 0 },
        getForwardRay: () => ({ direction: { x: 0, y: 0, z: 1 } }),
        getTarget: () => ({ x: 0, y: 0, z: 0 }),
      },
      pointerX: 0,
      pointerY: 0,
      onPointerObservable: new FakeObservable<unknown>(),
      onKeyboardObservable: new FakeObservable<unknown>(),
      onBeforeRenderObservable: new FakeObservable<unknown>(),
      getEngine: () => engine,
    };
    return { scene: scene as unknown as Scene, gl: engine._gl };
  }

  it("emits shader-compile diagnostic on link failure when enabled (off by default)", () => {
    const { scene, gl } = makeWebGlScene();
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: true });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;
    gl.linkProgram({});
    const diags = events.filter((e) => e.type === "graphics_diagnostic");
    expect(diags[0]).toMatchObject({
      category: "shader-compile",
      severity: "error",
      message: "LINK FAIL",
    });
    handle.stop();
  });

  it("does nothing when captureGraphicsDiagnostics is off", () => {
    const { scene, gl } = makeWebGlScene();
    const { ctx, events } = makeCtx(undefined, { captureGraphicsDiagnostics: false });
    const handle = babylonCollector({ scene, capture: { perf: false, camera: false } }).start(ctx)!;
    gl.linkProgram({});
    expect(events.some((e) => e.type === "graphics_diagnostic")).toBe(false);
    handle.stop();
  });
});

describe("readDeviceCaps", () => {
  it("maps a WebGL2 engine into a device block", () => {
    const { scene } = makeScene();
    expect(readDeviceCaps(scene)).toMatchObject({
      engine: "webgl2",
      vendor: "Acme",
      renderer: "GPU-9000",
      maxTextureSize: 8192,
    });
  });
});

describe("readSceneMeta", () => {
  it("classifies known Babylon camera class names", () => {
    expect(classifyCamera("ArcRotateCamera")).toBe("arc-rotate");
    expect(classifyCamera("FollowCamera")).toBe("follow");
    expect(classifyCamera("UniversalCamera")).toBe("free");
    expect(classifyCamera("FreeCamera")).toBe("free");
    expect(classifyCamera("SomethingElse")).toBe("other");
    expect(classifyCamera(undefined)).toBe("other");
  });

  it("reads camera kind/name and mesh count from a scene", () => {
    const scene = {
      activeCamera: { name: "mainCamera", getClassName: () => "ArcRotateCamera" },
      meshes: [{}, {}, {}],
    } as unknown as Scene;
    expect(readSceneMeta(scene)).toEqual({
      cameraType: "arc-rotate",
      cameraName: "mainCamera",
      meshCount: 3,
    });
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

describe("babylonCollector across client.pause() and resume()", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("drops open measurements and records nothing the paused camera does", async () => {
    const { scene, onPointerObservable, onBeforeRenderObservable } = makeScene();
    (scene.getEngine() as unknown as { getDeltaTime: () => number }).getDeltaTime = () => 16;
    const hero = {
      name: "hero",
      position: { x: 0, y: 0, z: 0 },
      getTotalVertices: () => 100,
      absolutePosition: { x: 0, y: 0, z: 0 },
      getBoundingInfo: () => ({
        boundingBox: {
          minimumWorld: { x: -1, y: -1, z: 9 },
          maximumWorld: { x: 1, y: 1, z: 11 },
        },
      }),
    };
    (scene as unknown as { meshes: unknown[] }).meshes = [hero];
    const camera = scene.activeCamera as unknown as { globalPosition: { x: number } };
    const pointer = pointerHarness(scene, onPointerObservable);
    const press = (type: number) =>
      onPointerObservable.trigger({ type, event: {}, pickInfo: null });
    const { client, ofType, xs } = pausableClient(
      babylonCollector({
        scene,
        capture: { hoverDwell: true, meshVisibility: true },
        meshVisibility: { windowMs: 5000 },
        actors: { hero: () => hero as never },
        sampling: { nodes: { hero: 1 } },
      }),
    );
    client.start();
    const observers = () =>
      [onPointerObservable, onBeforeRenderObservable].map((o) => o.observers.length);
    const before = observers();

    // Open a hover, a drag and a visibility window, and fill a frame-time window.
    pointer.state.under = { hit: true, pickedMesh: { name: "hero" } };
    pointer.move("mouse");
    press(POINTER_DOWN);
    for (let i = 0; i < 10; i++) onBeforeRenderObservable.trigger({});
    vi.advanceTimersByTime(900);

    client.pause();
    expect(observers()).toEqual([0, 0]); // a replay pays nothing for the connector
    expect(vi.getTimerCount()).toBe(0);
    camera.globalPosition.x = 99;
    hero.absolutePosition.x = 99;
    vi.advanceTimersByTime(60_000);
    camera.globalPosition.x = 2;
    hero.absolutePosition.x = 2;
    client.resume();
    expect(observers()).toEqual(before);

    // Finish everything that was open, then let one full window pass.
    press(POINTER_UP);
    pointer.state.under = null;
    pointer.move("mouse");
    onBeforeRenderObservable.trigger({});
    vi.advanceTimersByTime(5000);
    await client.stop();

    expect(ofType("hover_dwell")).toEqual([]);
    expect(ofType("camera_gesture")).toEqual([]);
    expect(ofType("mesh_visibility")).toMatchObject([{ mesh: "hero", visibleMs: 16 }]);
    expect(xs("camera_sample")).toEqual([1, 2]);
    expect(xs("node_transform")).toEqual([0, 2]);
  });
});

// The connector's picks run app code: `scene.pointerDownPredicate` and `gaze.predicate`.
// Babylon notifies observers in a plain loop, so an exception here would also keep the
// app's own observers from running. This is about the connector's own picks only. Babylon
// itself picks for a press or tap before it notifies anyone, so an exception there never
// gets as far as the connector.
describe("babylonCollector when a pick throws", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.useFakeTimers();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    warn.mockRestore();
  });

  const thrown = new Error("predicate failed");
  const warned = [expect.stringMatching(/^\[uptimizr\] a pick failed/), thrown];

  function start(options: Partial<Parameters<typeof babylonCollector>[0]>) {
    const { scene, onPointerObservable, onBeforeRenderObservable } = makeScene();
    const now = { value: 1000 };
    const { ctx, events } = makeCtx(now);
    /** Whether the host's predicate throws, and the mesh under the pointer otherwise. */
    const under: { throws: boolean; name?: string } = { throws: true };
    const hostPredicate = vi.fn(() => {
      if (under.throws) throw thrown;
      return true;
    });
    const run = () =>
      hostPredicate() && under.name
        ? { hit: true, pickedMesh: { name: under.name } }
        : { hit: false };
    // Like Babylon: `pick` runs the given predicate, or the host's own by default.
    const pick = vi.fn((_x: number, _y: number, predicate?: (mesh: unknown) => boolean) => {
      predicate?.({});
      return run();
    });
    Object.assign(scene, {
      pick,
      pointerDownPredicate: hostPredicate,
      pickWithRay: (_ray: unknown, predicate?: (mesh: unknown) => boolean) => {
        predicate?.({ name: "Cube" });
        return { hit: false };
      },
    });
    const handle = babylonCollector({ scene, ...options }).start(ctx)!;
    const appObserver = vi.fn();
    onPointerObservable.add(appObserver);
    const canvas = {};
    Object.assign(scene.getEngine(), { getRenderingCanvas: () => canvas });
    return {
      now,
      scene,
      under,
      pick,
      handle,
      appObserver,
      frame: () => onBeforeRenderObservable.trigger({}),
      /** Run `body` while the scene's canvas holds the Pointer Lock. */
      locked: (body: () => void) => withPointerLock(canvas, body),
      act: (type: number) =>
        onPointerObservable.trigger({
          type,
          event: { pointerType: "mouse", button: 0 },
          // As for a move in Babylon, where reading it can run the pick.
          get pickInfo() {
            return run();
          },
        }),
      ofType: (type: string) => events.filter((e) => e.type === type),
    };
  }

  it.each([
    ["move", POINTER_MOVE, "pointer_move"],
    ["release", POINTER_UP, "pointer_up"],
  ])("sends the event of a %s without a hit, and the app's observers run", (_name, act, type) => {
    const h = start({ capture: { camera: false, perf: false, buttons: true } });
    h.act(act);
    h.act(act === POINTER_MOVE ? POINTER_PICK : POINTER_MOVE);
    expect(h.ofType(type)).toHaveLength(1);
    expect(h.ofType(type)[0]).toMatchObject({ screen: [0.5, 0.5], source: "mouse" });
    expect(h.ofType(type)[0]).not.toHaveProperty("hitMesh");
    expect(h.ofType("mesh_interaction")).toEqual([]);
    expect(h.appObserver).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls).toEqual([warned]);
    h.handle.stop();
  });

  // Under Pointer Lock the connector picks at the crosshair itself, also for these.
  it.each([
    ["press", POINTER_DOWN, "pointer_down"],
    ["tap", POINTER_TAP, "pointer_click"],
  ])("sends the event of a %s aimed with the crosshair", (_name, act, type) => {
    const h = start({ capture: { camera: false, perf: false, buttons: true } });
    h.locked(() => h.act(act));
    expect(h.ofType(type)).toHaveLength(1);
    expect(h.ofType(type)[0]).not.toHaveProperty("hitMesh");
    expect(h.appObserver).toHaveBeenCalledTimes(1);
    h.handle.stop();
  });

  describe("with hover_dwell", () => {
    const hoverOnly = {
      capture: { camera: false, perf: false, pointerMove: false, hoverDwell: true },
      hoverDwell: { minDwellMs: 500, pickIntervalMs: 100 },
    };

    it("tries the move the pointer rests on once, not on every frame", () => {
      const h = start(hoverOnly);
      Object.assign(h.under, { throws: false, name: "Cube" });
      h.act(POINTER_MOVE); // 1000: on Cube
      h.under.throws = true;
      h.now.value = 1050;
      h.act(POINTER_MOVE); // waits
      for (let i = 0; i < 10; i++) {
        h.now.value += 100;
        h.frame();
      }
      expect(h.pick).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledTimes(1);
      h.handle.stop();
      expect(h.ofType("hover_dwell")).toEqual([]); // nobody knows how long it lasted
    });

    it("counts only the time after the gap when the pointer is on the same mesh again", () => {
      const h = start(hoverOnly);
      Object.assign(h.under, { throws: false, name: "Cube" });
      h.act(POINTER_MOVE); // 1000: on Cube
      h.under.throws = true;
      h.now.value = 2000;
      h.act(POINTER_MOVE);
      h.under.throws = false;
      h.now.value = 32_000;
      h.act(POINTER_MOVE); // on Cube again
      h.now.value = 33_000;
      h.handle.stop();
      expect(h.ofType("hover_dwell")).toMatchObject([{ mesh: "Cube", dwellMs: 1000 }]);
    });

    it.each([
      ["press", POINTER_DOWN],
      ["tap", POINTER_TAP],
    ])("takes a failed %s with the crosshair for an action on the mesh", (_name, act) => {
      const h = start(hoverOnly);
      Object.assign(h.under, { throws: false, name: "Cube" });
      h.act(POINTER_MOVE); // 1000: on Cube
      h.under.throws = true;
      h.now.value = 1500;
      h.locked(() => h.act(act));
      h.now.value = 3000;
      h.handle.stop();
      expect(h.ofType("hover_dwell")).toEqual([]);
    });
  });

  it("starts, and sends camera_sample without a gaze hit, when gaze.predicate throws", () => {
    const predicate = vi.fn(() => {
      throw thrown;
    });
    const h = start({
      capture: { perf: false, gaze: true },
      sampling: { camera: "frame" },
      suppressIdleSamples: false,
      gaze: { predicate },
    });
    h.frame();
    h.frame();
    expect(predicate).toHaveBeenCalledTimes(3);
    expect(h.ofType("camera_sample")).toHaveLength(3);
    expect(h.ofType("camera_sample")[0]).not.toHaveProperty("hitPoint");
    expect(warn.mock.calls).toEqual([warned]);
    h.handle.stop();
  });

  it("starts and keeps every channel running when an `actors` resolver throws", () => {
    const failed = new Error("not loaded yet");
    let throws = true;
    const resolver =
      <Node>(node: Node) =>
      () => {
        if (throws) throw failed;
        return node;
      };
    const lift = {
      computeWorldMatrix: () => {},
      absolutePosition: { x: 1, y: 2, z: 3 },
      absoluteRotationQuaternion: { x: 0, y: 0, z: 0, w: 1 },
      absoluteScaling: { x: 1, y: 1, z: 1 },
    } as unknown as TransformNode;
    const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1];
    const npc = {
      skeleton: { bones: [{ name: "Hand", getLocalMatrix: () => ({ m }) }] },
    } as unknown as AbstractMesh;
    const h = start({
      capture: { perf: false },
      suppressIdleSamples: false,
      actors: { lift: resolver(lift), npc: resolver(npc) },
      sampling: {
        camera: "frame",
        nodes: { lift: "frame" },
        bones: { npc: { include: ["Hand"], hz: "frame" } },
      },
    });
    h.frame();
    expect(h.ofType("node_transform")).toEqual([]);
    throws = false;
    h.frame();
    expect(h.ofType("node_transform")).toMatchObject([
      { nodeId: "lift" },
      { nodeId: "npc", boneId: "Hand" },
    ]);
    throws = true;
    h.frame();
    expect(h.ofType("camera_sample")).toHaveLength(4); // the start and three frames
    const message = expect.stringMatching(/^\[uptimizr\] resolving actor "%s" failed/);
    expect(warn.mock.calls).toEqual([
      [message, "lift", failed],
      [message, "npc", failed],
    ]);
    h.handle.stop();
  });
});
