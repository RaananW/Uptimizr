// @vitest-environment jsdom
// Runs PlayCanvas itself on its null graphics device. The metric comes from engine state, so a mock
// would keep passing after the engine drops a field: that hid the missing triangle counts.
import {
  AppBase,
  AppOptions,
  CameraComponentSystem,
  Entity,
  LightComponentSystem,
  Mat4,
  NullGraphicsDevice,
  PRIMITIVE_LINES,
  PRIMITIVE_TRIFAN,
  PRIMITIVE_TRISTRIP,
  RENDERSTYLE_WIREFRAME,
  RenderComponentSystem,
  StandardMaterial,
  VertexBuffer,
  VertexFormat,
} from "playcanvas";
import { anyEventSchema } from "@uptimizr/schema";
import { createAggregator } from "@uptimizr/sdk-core";
import type { CollectorContext, CollectorHandle, EventInput } from "@uptimizr/sdk-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playcanvasCollector } from "../collector.js";
import type { PlayCanvasCollectorOptions } from "../collector.js";

const BOX = 12; // triangles in PlayCanvas' box primitive
const INTERVAL = 1000;

const cleanups: Array<() => void> = [];

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A PlayCanvas app with a camera at the origin that looks along −Z. */
function setup() {
  const canvas = document.createElement("canvas");
  const app = new AppBase(canvas);
  cleanups.push(() => app.destroy());
  const options = new AppOptions();
  options.graphicsDevice = new NullGraphicsDevice(canvas);
  options.componentSystems = [CameraComponentSystem, LightComponentSystem, RenderComponentSystem];
  options.resourceHandlers = [];
  app.init(options);

  const addCamera = () => {
    const entity = new Entity("camera");
    entity.addComponent("camera", { nearClip: 0.1, farClip: 100 });
    app.root.addChild(entity);
    return entity;
  };
  const material = new StandardMaterial();
  material.update();
  /** Adds a box, in view unless the position says otherwise, and returns its mesh instance. */
  const addBox = (x = 0, y = 0, z = -10) => {
    const entity = new Entity("box");
    entity.addComponent("render", { type: "box", material });
    entity.setPosition(x, y, z);
    app.root.addChild(entity);
    return { entity, instance: entity.render!.meshInstances[0]! };
  };
  const camera = addCamera();
  return { app, camera, addCamera, addBox };
}

/** Starts the collector and returns the events it emits. */
function collect(
  { app, camera }: { app: AppBase; camera: Entity },
  capture: PlayCanvasCollectorOptions["capture"] = { resourceSample: true },
) {
  const events: EventInput[] = [];
  const ctx = {
    config: {} as never,
    sessionId: "s1",
    emit: (e) => void events.push(e),
    track: () => {},
    trackInput: () => {},
    reportCapabilityChange: () => {},
    setScene: () => {},
    setPositionProvider: () => {},
    createAggregation: (config) => {
      const aggregator = createAggregator({ ...config, emit: (e) => events.push(e) });
      return (snapshot) => aggregator.ingest(snapshot);
    },
    now: () => 0,
  } satisfies CollectorContext;
  const handle = playcanvasCollector({
    app,
    camera,
    capture: { camera: false, perf: false, ...capture },
    resourceSample: { intervalMs: INTERVAL },
    raycast: () => undefined,
  }).start(ctx) as CollectorHandle;
  cleanups.push(() => void handle.stop());
  return { events, handle };
}

/** The triangles reported after the engine renders one frame, in an event the collector accepts. */
function sampleTriangles(scene: ReturnType<typeof setup>): number | undefined {
  const { events } = collect(scene);
  scene.app.render();
  vi.advanceTimersByTime(INTERVAL);
  const sample = events.find((e) => e.type === "resource_sample");
  if (!sample) return undefined;
  const event = anyEventSchema.parse({
    ...sample,
    projectId: "p1",
    sessionId: "s1",
    sdkVersion: "1.0.0",
    ts: 1_700_000_000_000,
  });
  return event.type === "resource_sample" ? event.triangles : undefined;
}

describe("resource_sample on the real engine", () => {
  it("is opt-in", () => {
    const scene = setup();
    scene.addBox();
    const { events } = collect(scene, {});
    scene.app.render();
    vi.advanceTimersByTime(60_000);
    expect(events).toEqual([]);
  });

  it("reports the triangles of the last frame once per interval, until it stops", () => {
    const scene = setup();
    scene.addBox();
    scene.addBox(1);
    const { events, handle } = collect(scene);
    scene.app.render();

    vi.advanceTimersByTime(INTERVAL - 1);
    expect(events).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(events).toEqual([{ type: "resource_sample", triangles: 2 * BOX }]);

    scene.addBox(2);
    scene.app.render();
    vi.advanceTimersByTime(INTERVAL);
    expect(events[1]).toEqual({ type: "resource_sample", triangles: 3 * BOX });

    handle.stop();
    vi.advanceTimersByTime(5 * INTERVAL);
    expect(events).toHaveLength(2);
  });

  it("reports nothing before the first frame", () => {
    const scene = setup();
    scene.addBox();
    const { events } = collect(scene);
    vi.advanceTimersByTime(INTERVAL);
    expect(events).toEqual([]);
  });

  it("leaves out what the engine doesn't draw", () => {
    const scene = setup();
    scene.addBox();
    scene.addBox(500); // outside the view
    scene.addBox().instance.visible = false;
    scene.addBox().entity.enabled = false;
    expect(sampleTriangles(scene)).toBe(BOX);
  });

  it("counts a mesh instance once, also in two layers and for two cameras", () => {
    const scene = setup();
    const { layers } = scene.app.scene;
    const ids = [layers.getLayerByName("World")!.id, layers.getLayerByName("UI")!.id];
    scene.addBox().entity.render!.layers = ids;
    scene.addCamera();
    expect(sampleTriangles(scene)).toBe(BOX);
  });

  it("counts what only a shadow map shows", () => {
    const scene = setup();
    scene.addBox();
    scene.addBox(0, 20); // above the view, between the light and the box
    const light = new Entity("sun");
    light.addComponent("light", { type: "directional", castShadows: true, shadowDistance: 50 });
    scene.app.root.addChild(light);
    expect(sampleTriangles(scene)).toBe(2 * BOX);
  });

  it("counts what only a second camera shows", () => {
    const scene = setup();
    scene.addBox();
    scene.addBox(0, 0, 10); // behind the first camera
    scene.addCamera().setEulerAngles(0, 180, 0);
    expect(sampleTriangles(scene)).toBe(2 * BOX);
  });

  it.each([
    [5, 5 * BOX],
    [2.3, 2 * BOX],
    [0, undefined],
    [-1, undefined],
    [NaN, undefined],
    [Infinity, undefined],
  ])("with %s hardware instances, reports %s triangles", (count, triangles) => {
    const scene = setup();
    const { graphicsDevice } = scene.app;
    const format = VertexFormat.getDefaultInstancingFormat(graphicsDevice);
    const data = new Float32Array(16 * 5);
    for (let i = 0; i < 5; i++) data.set(new Mat4().data, 16 * i);
    const { instance } = scene.addBox();
    instance.setInstancing(new VertexBuffer(graphicsDevice, format, 5, { data: data.buffer }));
    instance.instancingCount = count;
    expect(sampleTriangles(scene)).toBe(triangles);
  });

  it("keeps the JS heap size when the engine has dropped a field", () => {
    vi.stubGlobal("performance", { now: () => 0, memory: { usedJSHeapSize: 1234 } });
    const scene = setup();
    scene.addBox();
    const { events } = collect(scene);
    scene.app.render();
    for (const layer of scene.app.scene.layers.layerList) {
      Object.defineProperty(layer, "meshInstances", { configurable: true, value: undefined });
    }
    vi.advanceTimersByTime(INTERVAL);
    for (const layer of scene.app.scene.layers.layerList)
      Reflect.deleteProperty(layer, "meshInstances");
    expect(events).toEqual([{ type: "resource_sample", jsHeapBytes: 1234 }]);
  });

  it("counts strips and fans by their vertices, and lines as no triangles", () => {
    const scene = setup();
    // The boxes share one mesh, so each of these gets a primitive of its own.
    const addPrimitive = (type: number, count: number) => {
      const { instance } = scene.addBox();
      const mesh = Object.create(instance.mesh!) as NonNullable<typeof instance.mesh>;
      mesh.primitive = [{ type, count, base: 0, baseVertex: 0, indexed: true }];
      instance.mesh = mesh;
    };
    addPrimitive(PRIMITIVE_TRISTRIP, 10);
    addPrimitive(PRIMITIVE_TRIFAN, 7);
    addPrimitive(PRIMITIVE_LINES, 30);
    expect(sampleTriangles(scene)).toBe(8 + 5);
  });

  it("counts a wireframe as no triangles", () => {
    const scene = setup();
    scene.addBox();
    const wireframe = scene.addBox();
    wireframe.entity.render!.renderStyle = RENDERSTYLE_WIREFRAME;
    expect(sampleTriangles(scene)).toBe(BOX);
  });

  it("leaves out a mesh instance with draw commands, whose counts are on the GPU", () => {
    const scene = setup();
    scene.addBox();
    scene.addBox().instance.setMultiDraw(null, 2);
    expect(sampleTriangles(scene)).toBe(BOX);
  });
});

describe("frame_perf on the real engine", () => {
  it("reads the FPS the engine counts", () => {
    const scene = setup();
    const { events } = collect(scene, { perf: true });
    scene.app.start(); // ticks on the fake timers' animation frames
    vi.advanceTimersByTime(4000);
    const fps = events.flatMap((e) => (e.type === "frame_perf" ? [e.fps] : []));
    expect(fps.at(-1)).toBeGreaterThan(50);
    expect(fps.at(-1)).toBeLessThan(70);
  });
});
