// The session replay on Babylon core (WebGL): the fallback backend for browsers
// without a WebGPU adapter. Loaded only through a dynamic import, and only when
// the panel falls back to core (ADR 0056).

import { Engine } from "@babylonjs/core/Engines/engine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { Color3, Color4, Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";

import { PANEL_ENGINE_OPTIONS } from "../../lib/engineOptions";
import { disableWheelZoom, stepZoom } from "../../lib/orbitZoom";
import { CLEAR_RGBA, type Vec3Tuple } from "../../lib/panelScene";
import { createCoreProxyBackdrop } from "../../render/coreProxyBackdrop";
import {
  ACTOR_MARKER_DIAMETER,
  CAMERA_MARKER,
  CONE,
  coneTransform,
  FRUSTUM_RGB,
  GLOW_RGB,
  GROUND,
  REPLAY_HOME,
  type Segment,
} from "./model";
import type { BuildReplayRenderer } from "./types";

/**
 * Rendering group for the click and pick overlays (rays, hit crosses, glow,
 * persistent marks). Group 1 renders after the scene with depth cleared, so the
 * overlays are never hidden by the gaze cone, the proxy or a loaded model.
 */
const OVERLAY_GROUP = 1;

const v3 = (p: Vec3Tuple) => new Vector3(p[0], p[1], p[2]);

export const buildReplayRenderer: BuildReplayRenderer = async ({ canvas }) => {
  const engine = new Engine(canvas, true, PANEL_ENGINE_OPTIONS);
  const scene = new Scene(engine);
  scene.clearColor = new Color4(...CLEAR_RGBA);

  const camera = new ArcRotateCamera(
    "birdview-cam",
    REPLAY_HOME.alpha,
    REPLAY_HOME.beta,
    REPLAY_HOME.radius,
    Vector3.Zero(),
    scene,
  );
  camera.attachControl(canvas, true);
  disableWheelZoom(camera);
  new HemisphericLight("replay-light", new Vector3(0, 1, 0), scene);

  // First-person "follow" camera (ADR 0035), driven entirely from the recorded
  // pose. No input is attached: the playhead drives it.
  const followCam = new UniversalCamera("replay-follow-cam", Vector3.Zero(), scene);
  followCam.minZ = 0.05;
  followCam.fov = Math.PI / 3;
  scene.activeCamera = camera;
  let follow = false;
  const applyView = (next: boolean) => {
    if (next === follow) return;
    follow = next;
    if (follow) {
      camera.detachControl();
      scene.activeCamera = followCam;
    } else {
      scene.activeCamera = camera;
      camera.attachControl(canvas, true);
    }
  };

  // Neutral reference frame: a ground grid so camera motion reads clearly.
  const ground = MeshBuilder.CreateGround(
    "replay-ground",
    { width: GROUND.size, height: GROUND.size, subdivisions: GROUND.subdivisions },
    scene,
  );
  const gridMat = new StandardMaterial("replay-ground-mat", scene);
  gridMat.diffuseColor = new Color3(...GROUND.rgb);
  gridMat.wireframe = true;
  ground.material = gridMat;

  const proxies = createCoreProxyBackdrop(scene);

  const unlit = (name: string, rgb: readonly [number, number, number]) => {
    const mat = new StandardMaterial(name, scene);
    mat.disableLighting = true;
    mat.emissiveColor = new Color3(rgb[0], rgb[1], rgb[2]);
    return mat;
  };

  const marker = MeshBuilder.CreateSphere(
    "replay-camera-origin",
    { diameter: CAMERA_MARKER.diameter, segments: 12 },
    scene,
  );
  marker.material = unlit("replay-camera-origin-mat", CAMERA_MARKER.rgb);
  marker.isPickable = false;

  let frustum: LinesMesh = MeshBuilder.CreateLines(
    "replay-camera-frustum",
    { points: [Vector3.Zero(), new Vector3(0, 0, 1)], updatable: true },
    scene,
  );
  frustum.color = new Color3(...FRUSTUM_RGB);
  frustum.isPickable = false;

  // The translucent field-of-view cone: a unit cylinder along Y with its apex at
  // +Y, placed and sized each frame by `coneTransform`.
  const cone = MeshBuilder.CreateCylinder(
    "replay-camera-cone",
    { height: 1, diameterTop: 0, diameterBottom: 1, tessellation: CONE.tessellation },
    scene,
  );
  const coneMat = unlit("replay-camera-cone-mat", CONE.rgb);
  coneMat.alpha = CONE.alpha;
  coneMat.backFaceCulling = false;
  cone.material = coneMat;
  cone.isPickable = false;
  cone.isVisible = false;
  cone.rotationQuaternion = new Quaternion();

  // `CreateLineSystem` warns when handed zero lines, so a system is only built
  // while there is geometry, replacing the previous one.
  const rebuildLines = (prev: Mesh | null, name: string, segments: readonly Segment[]) => {
    prev?.dispose();
    if (segments.length === 0) return null;
    const lines = segments.map((s) => [v3(s.a), v3(s.b)]);
    const colors = segments.map((s) => {
      const c = new Color4(...s.rgba);
      return [c, c];
    });
    const mesh = MeshBuilder.CreateLineSystem(name, { lines, colors, useVertexAlpha: true }, scene);
    mesh.isPickable = false;
    // A crosshair click fires straight down the view direction, so its ray lies
    // inside the cone and on the gaze line; group 1 keeps it visible.
    mesh.renderingGroupId = OVERLAY_GROUP;
    return mesh;
  };
  let persistent: Mesh | null = null;
  let trailRays: Mesh | null = null;
  let trailHits: Mesh | null = null;

  const glow = MeshBuilder.CreateSphere("replay-glow", { diameter: 1, segments: 12 }, scene);
  const glowMat = unlit("replay-glow-mat", GLOW_RGB);
  glowMat.alpha = 0;
  glow.material = glowMat;
  glow.isPickable = false;
  glow.isVisible = false;
  glow.renderingGroupId = OVERLAY_GROUP;

  const identity = Matrix.Identity();
  const onResize = () => engine.resize();

  return {
    setProxyBoxes: (meshes) => proxies.sync(meshes),
    setProxyBoxesVisible: (visible) => proxies.setVisible(visible),
    addActorMarker(rgb) {
      const mesh = MeshBuilder.CreateSphere(
        "replay-actor",
        { diameter: ACTOR_MARKER_DIAMETER, segments: 12 },
        scene,
      );
      mesh.material = unlit("replay-actor-mat", rgb);
      mesh.isPickable = false;
      return {
        place(position) {
          mesh.isVisible = position !== null;
          if (position) mesh.position.set(position[0], position[1], position[2]);
        },
      };
    },
    setMarkerScale: (scale) => marker.scaling.setAll(scale),
    frameOrbit(pose) {
      // `setTarget` re-derives the angles from the current position; the pose
      // already accounts for that, so it is applied after.
      camera.setTarget(v3(pose.target));
      camera.alpha = pose.alpha;
      camera.beta = pose.beta;
      camera.radius = pose.radius;
    },
    setCamera(pose, nextFollow) {
      applyView(nextFollow);
      const birdview = pose !== null && !follow;
      marker.isVisible = birdview;
      frustum.isVisible = birdview;
      cone.isVisible = birdview;
      if (!pose) return;
      if (follow) {
        // First person: the viewer *is* the camera.
        followCam.position.set(...pose.position);
        followCam.setTarget(v3(pose.tip));
        followCam.fov = pose.fov;
        return;
      }
      marker.position.set(...pose.position);
      frustum = MeshBuilder.CreateLines(
        "replay-camera-frustum",
        { points: [v3(pose.position), v3(pose.tip)], instance: frustum },
        scene,
      );
      const t = coneTransform(pose);
      cone.position.set(...t.position);
      cone.rotationQuaternion!.set(...t.rotation);
      cone.scaling.set(...t.scaling);
    },
    setPersistentMarks(segments) {
      persistent = rebuildLines(persistent, "replay-persistent-marks", segments);
    },
    setTrails(rays, hits) {
      trailRays = rebuildLines(trailRays, "replay-trail-lines", rays);
      trailHits = rebuildLines(trailHits, "replay-trail-hits", hits);
    },
    setGlow(g) {
      glow.isVisible = g !== null;
      if (!g) return;
      glow.scaling.setAll(g.scale);
      glow.position.set(...g.position);
      glowMat.alpha = g.alpha;
    },
    project(point) {
      const w = canvas.clientWidth || engine.getRenderWidth();
      const h = canvas.clientHeight || engine.getRenderHeight();
      const active = scene.activeCamera ?? camera;
      const p = Vector3.Project(
        v3(point),
        identity,
        scene.getTransformMatrix(),
        active.viewport.toGlobal(w, h),
      );
      return { x: p.x, y: p.y, visible: p.z >= 0 && p.z <= 1 };
    },
    zoom: (factor) => {
      if (!follow) stepZoom(camera, factor);
    },
    async loadModel(file) {
      const [{ loadSceneBackdrop }] = await Promise.all([
        import("@uptimizr/replay/babylon"),
        // Side effect: registers Babylon's glTF loader plugin for `.glb`/`.gltf`.
        import("@babylonjs/loaders/glTF"),
      ]);
      const backdrop = await loadSceneBackdrop(scene, file);
      return { meshCount: backdrop.meshes.length, dispose: () => backdrop.dispose() };
    },
    start(loop) {
      engine.runRenderLoop(() => {
        loop.beforeFrame(performance.now());
        scene.render();
        loop.afterRender();
      });
      window.addEventListener("resize", onResize);
    },
    dispose() {
      window.removeEventListener("resize", onResize);
      scene.dispose();
      engine.dispose();
    },
  };
};
