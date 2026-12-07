import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Bone } from "@babylonjs/core/Bones/bone.js";
import { Skeleton } from "@babylonjs/core/Bones/skeleton.js";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { Ray } from "@babylonjs/core/Culling/ray.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
// Registers the default material, without which Babylon picks bounding boxes only.
import "@babylonjs/core/Materials/standardMaterial.js";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBoxVertexData } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { Observable } from "@babylonjs/core/Misc/observable.js";
import { Scene } from "@babylonjs/core/scene.js";
import { WebXRInputSource } from "@babylonjs/core/XR/webXRInputSource.js";
import type { AnyEvent, CoordinateHandedness, Quat, Vec3 } from "@uptimizr/schema";
import {
  fromCanonicalPosition,
  fromCanonicalQuat,
  toCanonicalQuat,
  UptimizrClient,
} from "@uptimizr/sdk-core";
import type { EventInput } from "@uptimizr/sdk-core";
import { babylonArPlacementCollector } from "../arPlacement.js";
import type { ArPlacementSettleInput } from "../arPlacement.js";
import { babylonBoundaryCollector } from "../boundaryProximity.js";
import { babylonCollector } from "../collector.js";
import { readConnector } from "../connector.js";
import { scanSceneProxy } from "../proxy.js";
import { babylonXrCollector } from "../xr.js";

/**
 * One physical scene, described once in canonical coordinates and built in a real Babylon
 * scene of either handedness. Whatever the connector sends must be the same for both.
 */
const EYE: Vec3 = [2, 3, -6];
const TARGET: Vec3 = [1.2, 0.6, 2];
const CRATE: Vec3 = [1, 0.5, 2];
const PLACED: Vec3 = [0.5, 0, 1.5];
const BONE: Vec3 = [0.1, 0.4, 0.3];

function quat(axis: Vec3, angle: number): Quat {
  const s = Math.sin(angle / 2) / Math.hypot(...axis);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}
const CRATE_ROTATION = quat([1, 2, 3], 0.4);
const BONE_ROTATION = quat([3, -1, 2], 0.7);

type CameraType = "free" | "arc-rotate";
interface BuildOptions {
  cameraType?: CameraType;
  /** Set `useRightHandedSystem` only after tracking started (but before content exists). */
  setLate?: boolean;
}

const engines: NullEngine[] = [];
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  for (const engine of engines.splice(0)) engine.dispose();
});

function makeScene() {
  const engine = new NullEngine();
  engines.push(engine);
  vi.spyOn(engine, "getDeltaTime").mockReturnValue(16);
  vi.spyOn(engine, "getFps").mockReturnValue(60);
  return new Scene(engine);
}

function addContent(scene: Scene, handedness: CoordinateHandedness, cameraType: CameraType) {
  const point = (p: Vec3) => Vector3.FromArray(fromCanonicalPosition(p, handedness));
  const rotation = (q: Quat) => Quaternion.FromArray(fromCanonicalQuat(q, handedness));

  const camera =
    cameraType === "free"
      ? new FreeCamera("camera", point(EYE), scene)
      : new ArcRotateCamera("camera", 0, 1, 5, point(TARGET), scene);
  const look = (eye: Vec3, target: Vec3, up: Vec3 = [0, 1, 0]) => {
    if (camera instanceof ArcRotateCamera) {
      camera.setTarget(point(target));
      camera.setPosition(point(eye));
    } else {
      camera.upVector = point(up);
      camera.position = point(eye);
      camera.setTarget(point(target));
    }
    camera.computeWorldMatrix(true);
  };
  look(EYE, TARGET);

  // A box whose vertices are mirrored with the frame, so its UVs sit on the same faces.
  const box = (name: string) => {
    const mesh = new Mesh(name, scene);
    const data = CreateBoxVertexData({ size: 1 });
    if (handedness === "right") {
      for (const values of [data.positions!, data.normals!]) {
        for (let i = 2; i < values.length; i += 3) values[i] = -values[i]!;
      }
      data.indices!.reverse();
    }
    data.applyToMesh(mesh);
    return mesh;
  };
  const crate = box("crate");
  crate.position = point(CRATE);
  crate.rotationQuaternion = rotation(CRATE_ROTATION);
  crate.scaling.set(1, 2, 1.5);
  const lid = box("lid");
  lid.parent = crate;
  lid.position = point([0, 0.6, 0.2]);
  lid.scaling.setAll(0.2);
  const skeleton = new Skeleton("skeleton", "skeleton", scene);
  new Bone(
    "arm",
    skeleton,
    null,
    Matrix.Compose(Vector3.One(), rotation(BONE_ROTATION), point(BONE)),
  );
  // A transform node is enough: the connector only reads `skeleton` off the actor.
  const rig = new TransformNode("rig", scene) as TransformNode & { skeleton?: Skeleton };
  rig.skeleton = skeleton;

  return { camera, look, point };
}

/** Round, and drop `-0`, so the two frames compare equal despite float noise. */
function rounded(value: unknown): unknown {
  if (typeof value === "number") return Math.round(value * 1e3) / 1e3 + 0;
  if (Array.isArray(value)) return value.map(rounded);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rounded(v)]));
  }
  return value;
}

/** Drive every world-space capture channel and return what reaches the transport. */
async function record(
  handedness: CoordinateHandedness,
  { cameraType = "free", setLate = false }: BuildOptions = {},
) {
  const scene = makeScene();
  if (!setLate) scene.useRightHandedSystem = handedness === "right";

  const sent: AnyEvent[] = [];
  const client = new UptimizrClient({
    projectId: "p",
    endpoint: "https://c",
    flushIntervalMs: 0,
    transport: {
      send: async (batch) => {
        sent.push(...(JSON.parse(JSON.stringify(batch.events)) as AnyEvent[]));
        return true;
      },
    },
  });
  client.use(
    babylonCollector({
      scene,
      capture: { gaze: true, hoverDwell: true, meshVisibility: true },
      meshVisibility: { boundingBox: true },
      actors: { crate: "crate", rig: "rig" },
      sampling: {
        camera: "frame",
        pointerMove: "frame",
        nodes: { crate: { hz: "frame", include: "*" } },
        bones: { rig: { hz: "frame", include: ["arm"] } },
      },
    }),
  );
  // Diagnostics get the camera position from the connector (#154).
  let emit!: (event: EventInput) => void;
  client.use({ name: "errors", start: (ctx) => void (emit = ctx.emit) });

  const trigger = { pressed: false, onButtonStateChangedObservable: new Observable() };
  const controllers: WebXRInputSource[] = [];
  client.use(
    babylonXrCollector({
      experience: {
        input: { controllers, onControllerAddedObservable: new Observable() },
      } as never,
      sampleMs: 1500, // after the pose below is set
      raycast: (origin, direction) => {
        const ray = new Ray(Vector3.FromArray(origin), Vector3.FromArray(direction), 100);
        const pick = scene.pickWithRay(ray);
        return pick?.pickedPoint
          ? { point: pick.pickedPoint.asArray() as Vec3, name: pick.pickedMesh!.name }
          : undefined;
      },
    }),
  );
  const settle = new Observable<ArPlacementSettleInput>();
  client.use(babylonArPlacementCollector({ scene, onSettleObservable: settle }));

  // Controllers present at start are hooked, so add it first; its pose arrives below.
  const controller = new WebXRInputSource(
    scene,
    { handedness: "left", targetRayMode: "tracked-pointer" } as XRInputSource,
    { doNotLoadControllerMesh: true },
  );
  controller.motionController = {
    getComponentOfType: (type: string) => (type === "trigger" ? trigger : null),
    updateFromXRFrame: () => {},
    dispose: () => {},
  } as never;
  if (!setLate) controllers.push(controller);

  client.start();
  if (setLate) scene.useRightHandedSystem = handedness === "right";
  const { look, point } = addContent(scene, handedness, cameraType);
  scene.render();
  scene.render();
  emit({ type: "runtime_error", kind: "error", message: "boom" } as EventInput);

  // Pointer: hover the crate and leave it, then press, move the camera, release, tap and pick.
  const [x, y] = [scene.getEngine().getRenderWidth() / 2, scene.getEngine().getRenderHeight() / 2];
  const pointer = (type: number, at = [x + 4, y - 3]) => {
    [scene.pointerX, scene.pointerY] = at as [number, number];
    const pickInfo = type === 4 ? null : scene.pick(scene.pointerX, scene.pointerY);
    const info = { type, event: { button: 0, pointerType: "mouse" }, pickInfo };
    scene.onPointerObservable.notifyObservers(info as never, type);
  };
  pointer(0x04);
  vi.advanceTimersByTime(600);
  pointer(0x04, [1, 1]);
  look([-3, 2, -5], [1, 0.5, 2.5]);
  scene.render();
  pointer(0x01);
  look([-4, 2.5, -3], [1.4, 0.5, 2.2], [0.1, 1, 0.3]);
  pointer(0x02);
  pointer(0x20);
  pointer(0x10);

  // WebXR poses are right-handed in both scenes; Babylon converts them for its own frame.
  // This one stands in front of the crate and looks at it (−Z), slightly to the left.
  const [qx, qy, qz, qw] = quat([0, 1, 0], 0.05);
  const pose = {
    transform: {
      position: { x: 1.1, y: 0.6, z: 4 },
      orientation: { x: qx, y: qy, z: qz, w: qw },
    },
  };
  if (!setLate) {
    controller.updateFromXRFrame(
      { getPose: () => pose } as never,
      {} as never,
      { parent: null } as never,
      { worldScalingFactor: 1 } as never,
    );
    controller.pointer.computeWorldMatrix(true);
    trigger.onButtonStateChangedObservable.notifyObservers({ pressed: true });
  }
  vi.advanceTimersByTime(2000); // perf and XR pose timers

  settle.notifyObservers({ position: point(PLACED) });
  await client.stop("manual");

  return sent
    .filter((e) => e.type !== "session_start" && e.type !== "session_end")
    .map((e) => {
      const { ts: _ts, sessionId: _sessionId, ...event } = e;
      return rounded(event) as AnyEvent & Record<string, unknown>;
    });
}

const find = (events: Array<Record<string, unknown>>, match: Record<string, unknown>) =>
  events.find((e) => Object.entries(match).every(([k, v]) => e[k] === v))!;

describe("right-handed scenes", () => {
  for (const cameraType of ["free", "arc-rotate"] as const) {
    it(`sends the same data as a left-handed scene (${cameraType} camera)`, async () => {
      const left = await record("left", { cameraType });
      const right = await record("right", { cameraType });
      expect(right).toEqual(left);

      // Both are canonical, not merely equal.
      const away = TARGET.map((t, i) => t - EYE[i]!);
      const direction = away.map((v) => v / Math.hypot(...away));
      const sample = find(right, { type: "camera_sample" });
      expect(sample).toMatchObject(rounded({ position: EYE, direction }) as object);
      if (cameraType === "arc-rotate") expect(sample.target).toEqual(TARGET);
      expect(sample.hitMesh).toBe("crate");
      const cameraToHit = (sample.hitPoint as Vec3).map((v, i) => v - EYE[i]!);
      const along = cameraToHit.reduce((sum, v, i) => sum + v * direction[i]!, 0);
      expect(along).toBeCloseTo(Math.hypot(...cameraToHit), 2);
      expect(find(right, { type: "runtime_error" }).position).toEqual(EYE);
      expect(find(right, { type: "frame_perf" }).position).toEqual([-4, 2.5, -3]);

      const bounds = find(right, { type: "mesh_visibility", mesh: "crate" }).bounds as number[];
      expect(bounds[2]).toBeGreaterThan(0.5);
      expect(bounds[5]).toBeLessThan(3.5);

      expect(find(right, { nodeId: "crate", childPath: undefined, boneId: undefined })).toEqual(
        expect.objectContaining({
          position: CRATE,
          rotation: rounded(CRATE_ROTATION),
          scale: [1, 2, 1.5],
        }),
      );
      expect(find(right, { nodeId: "crate", childPath: "lid" })).toBeDefined();
      expect(find(right, { nodeId: "rig", boneId: "arm" })).toMatchObject({
        position: BONE,
        rotation: rounded(BONE_ROTATION),
      });

      for (const type of ["pointer_move", "pointer_down", "pointer_up", "pointer_click"]) {
        const event = find(right, { type, source: "mouse" });
        expect(event.hitMesh).toBe("crate");
        expect((event.hitPoint as Vec3)[2]).toBeGreaterThan(0.5);
      }
      const pick = find(right, { type: "mesh_interaction", kind: "pick" });
      expect((pick.point as Vec3)[2]).toBeGreaterThan(0.5);
      expect(pick.uv).toBeDefined();
      expect(find(right, { type: "hover_dwell" }).mesh).toBe("crate");
      expect(find(right, { type: "camera_gesture" }).kind).toBe("orbit");

      for (const type of ["pointer_move", "pointer_click"]) {
        const event = find(right, { type, source: "xr-controller" });
        expect(event.ray).toEqual(
          rounded({ origin: [1.1, 0.6, -4], direction: [-Math.sin(0.05), 0, Math.cos(0.05)] }),
        );
        expect(event.hitMesh).toBe("crate");
        expect((event.hitPoint as Vec3)[2]).toBeGreaterThan(0.5);
      }
      const select = find(right, { type: "mesh_interaction", kind: "select" });
      expect((select.point as Vec3)[2]).toBeGreaterThan(0.5);

      expect(find(right, { type: "ar_placement" }).position).toEqual(PLACED);
    });
  }

  it("converts when the scene is set to right-handed after tracking started", async () => {
    const late = { setLate: true };
    expect(await record("right", late)).toEqual(await record("left", late));
  });

  it("scans the same scene proxy, apart from the recorded source handedness", () => {
    const scan = (handedness: CoordinateHandedness) => {
      const scene = makeScene();
      scene.useRightHandedSystem = handedness === "right";
      addContent(scene, handedness, "free");
      return scanSceneProxy(scene, { sceneId: "lobby", now: () => 1 });
    };
    const left = scan("left");
    const right = scan("right");
    expect(rounded({ ...right, handedness: "", contentHash: "" })).toEqual(
      rounded({ ...left, handedness: "", contentHash: "" }),
    );
    expect(right.handedness).toBe("right");
    const crate = right.meshes.find((m) => m.name === "crate")!;
    expect(crate.aabb[2]).toBeGreaterThan(0.5);
    expect(rounded(crate.world)).toEqual(
      rounded({ position: CRATE, rotation: CRATE_ROTATION, scale: [1, 2, 1.5] }),
    );
  });

  it("marks every session's data as canonical and keeps the native handedness", () => {
    const scene = makeScene();
    expect(readConnector(scene)).toMatchObject({
      coordinateSystem: { handedness: "left" },
      worldFrame: "canonical",
    });
    scene.useRightHandedSystem = true;
    expect(readConnector(scene)).toMatchObject({
      coordinateSystem: { handedness: "right" },
      worldFrame: "canonical",
    });
  });

  it.each([false, true])("converts a boundary approach (right-handed: %s)", (rightHanded) => {
    // WebXR poses are right-handed in both kinds of scene.
    const scene = makeScene();
    scene.useRightHandedSystem = rightHanded;
    const onXRFrameObservable = new Observable<object>();
    const emit = vi.fn();
    const bounds = [-2, 2].flatMap((x) => [-2 * x, 2 * x].map((z) => ({ x, y: 0, z: z / 2 })));
    const handle = babylonBoundaryCollector({
      experience: {
        baseExperience: {
          sessionManager: {
            scene,
            referenceSpace: { boundsGeometry: bounds },
            onXRFrameObservable,
          },
        },
      } as never,
    }).start({ now: () => 0, emit } as never)!;
    const position = { x: 1.8, y: 1.6, z: 1 };
    onXRFrameObservable.notifyObservers({ getViewerPose: () => ({ transform: { position } }) });
    handle.stop();
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ position: [1.8, 1.6, -1] }));
  });

  it("leaves a placement position that is already a canonical tuple alone", () => {
    const scene = makeScene();
    scene.useRightHandedSystem = true;
    const settle = new Observable<ArPlacementSettleInput>();
    const emit = vi.fn();
    babylonArPlacementCollector({ scene, onSettleObservable: settle }).start({
      now: () => 0,
      emit,
    } as never);
    settle.notifyObservers({ position: PLACED });
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ position: PLACED }));
  });

  it("maps a rotation the way Babylon's own matrix reflection does", () => {
    const q: Quat = [...CRATE_ROTATION];
    const matrix = Matrix.FromQuaternionToRef(Quaternion.FromArray(q), new Matrix());
    const reflected = Quaternion.FromRotationMatrix(matrix.toggleModelMatrixHandInPlace());
    expect(rounded(toCanonicalQuat(q, "right"))).toEqual(rounded(reflected.asArray()));
  });
});
