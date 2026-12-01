// The session replay on Babylon Lite (WebGPU): the default backend (ADR 0056).
// Loaded only through a dynamic import once `detectRenderBackend()` resolves to
// "lite".
//
// - The overlays (rays, hit crosses, persistent marks) are line systems drawn with
//   `depthCompare: "always"`, the counterpart of core's depth-cleared rendering
//   group: they stay visible through the gaze cone and a loaded model. They are
//   pooled, so a playing replay updates buffers in place instead of creating
//   meshes every frame.
// - Rendering is on demand: a frame is drawn when the playhead or the view moved.

import {
  addToScene,
  createCylinder,
  createFreeCamera,
  createLineMaterial,
  createLines,
  createLineSystem,
  createSphere,
  createStandardMaterial,
  getViewMatrix,
  getViewProjectionMatrix,
  markMaterialUboDirty,
  projectWorldToScreen,
  removeFromScene,
  setMeshVisible,
  updateLineSystem,
  vec3,
} from "@babylonjs/lite";
import type {
  Color4,
  EngineContext,
  Mesh,
  SceneContext,
  StandardMaterialProps,
  Vec3,
} from "@babylonjs/lite";

import { CLEAR_RGBA, type Vec3Tuple } from "../../lib/panelScene";
import { createLitePanel } from "../../render/litePanel";
import { createLiteProxyBackdrop } from "../../render/liteProxyBackdrop";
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

/** An unlit material (Lite shades emissive × diffuse when unlit, so diffuse is white). */
function unlit(rgb: readonly [number, number, number], alpha = 1): StandardMaterialProps {
  const mat = createStandardMaterial();
  mat.disableLighting = true;
  mat.diffuseColor = [1, 1, 1];
  mat.specularColor = [0, 0, 0];
  mat.emissiveColor = [rgb[0], rgb[1], rgb[2]];
  mat.alpha = alpha;
  return mat;
}

function addUnlitSphere(
  engine: EngineContext,
  scene: SceneContext,
  diameter: number,
  material: StandardMaterialProps,
): Mesh {
  const mesh = createSphere(engine, { diameter, segments: 12 });
  mesh.pickable = false;
  mesh.material = material;
  addToScene(scene, mesh);
  return mesh;
}

const ORIGIN: Vec3 = { x: 0, y: 0, z: 0 };
const CLEAR: Color4 = { r: 0, g: 0, b: 0, a: 0 };

/**
 * A line system of colored segments drawn over everything. Updated in place;
 * it is only rebuilt (at double the size) when it runs out of segments. Unused
 * segments collapse to a transparent point.
 */
function createOverlayLines(engine: EngineContext, scene: SceneContext, name: string) {
  let mesh: Mesh | null = null;
  let capacity = 0;
  return {
    set(segments: readonly Segment[]): void {
      if (segments.length === 0 && !mesh) return;
      const lines: Vec3[][] = [];
      const colors: Color4[][] = [];
      const fill = (size: number) => {
        lines.length = 0;
        colors.length = 0;
        for (let i = 0; i < size; i++) {
          const s = segments[i];
          if (!s) {
            lines.push([ORIGIN, ORIGIN]);
            colors.push([CLEAR, CLEAR]);
            continue;
          }
          const c = { r: s.rgba[0], g: s.rgba[1], b: s.rgba[2], a: s.rgba[3] };
          lines.push([vec3(...s.a), vec3(...s.b)]);
          colors.push([c, c]);
        }
      };
      if (segments.length > capacity) {
        if (mesh) removeFromScene(scene, mesh);
        capacity = Math.max(16, capacity * 2, segments.length);
        fill(capacity);
        const material = createLineMaterial({
          name,
          useVertexColor: true,
          useVertexAlpha: true,
          depthCompare: "always",
          depthWrite: false,
        });
        mesh = createLineSystem(engine, { name, lines, colors, useVertexAlpha: true, material });
        mesh.pickable = false;
        addToScene(scene, mesh);
        return;
      }
      fill(capacity);
      updateLineSystem(engine, mesh!, { lines, colors });
    },
  };
}

/** The ground grid as lines (Lite has no wireframe material). */
function groundGrid(engine: EngineContext): Mesh {
  const half = GROUND.size / 2;
  const step = GROUND.size / GROUND.subdivisions;
  const lines: Vec3[][] = [];
  for (let i = 0; i <= GROUND.subdivisions; i++) {
    const t = -half + i * step;
    lines.push([vec3(-half, 0, t), vec3(half, 0, t)]);
    lines.push([vec3(t, 0, -half), vec3(t, 0, half)]);
  }
  const [r, g, b] = GROUND.rgb;
  const mesh = createLineSystem(engine, { name: "replay-ground", lines, color: { r, g, b, a: 1 } });
  mesh.pickable = false;
  return mesh;
}

export const buildReplayRenderer: BuildReplayRenderer = async ({ canvas, inputTarget }) => {
  const panel = await createLitePanel({
    canvas,
    inputTarget,
    home: { target: [0, 0, 0], ...REPLAY_HOME },
    clearColor: CLEAR_RGBA,
    lightDirection: [0, 1, 0],
  });
  const { engine, scene, camera } = panel;

  // First-person "follow" camera (ADR 0035), driven entirely from the recorded
  // pose. No input is attached: the playhead drives it.
  const followCam = createFreeCamera(vec3(0, 0, 0), vec3(0, 0, 1));
  followCam.nearPlane = 0.05;
  followCam.fov = Math.PI / 3;
  let follow = false;
  const applyView = (next: boolean) => {
    if (next === follow) return;
    follow = next;
    scene.camera = follow ? followCam : camera;
    panel.setOrbitControl(!follow);
  };

  addToScene(scene, groundGrid(engine));
  const proxies = createLiteProxyBackdrop(panel);

  const marker = addUnlitSphere(engine, scene, CAMERA_MARKER.diameter, unlit(CAMERA_MARKER.rgb));
  const [fr, fg, fb] = FRUSTUM_RGB;
  const frustum = createLines(engine, {
    name: "replay-camera-frustum",
    points: [vec3(0, 0, 0), vec3(0, 0, 1)],
    color: { r: fr, g: fg, b: fb, a: 1 },
  });
  frustum.pickable = false;
  addToScene(scene, frustum);

  // The translucent field-of-view cone: a unit cylinder along Y with its apex at
  // +Y, placed and sized each frame by `coneTransform`.
  const cone = createCylinder(engine, {
    height: 1,
    diameterTop: 0,
    diameterBottom: 1,
    tessellation: CONE.tessellation,
  });
  const coneMat = unlit(CONE.rgb, CONE.alpha);
  coneMat.backFaceCulling = false;
  cone.material = coneMat;
  cone.pickable = false;
  addToScene(scene, cone);

  const persistent = createOverlayLines(engine, scene, "replay-persistent-marks");
  const trailRays = createOverlayLines(engine, scene, "replay-trail-lines");
  const trailHits = createOverlayLines(engine, scene, "replay-trail-hits");

  // Created translucent, so it sits in the blended pass; drawn after the cone.
  const glowMat = unlit(GLOW_RGB, 0.5);
  const glow = addUnlitSphere(engine, scene, 1, glowMat);
  glow.renderOrder = 10;

  for (const mesh of [marker, frustum, cone, glow]) setMeshVisible(mesh, false);

  const place = (mesh: Mesh, p: Vec3Tuple) => mesh.position.set(p[0], p[1], p[2]);

  return {
    setProxyBoxes: (meshes) => proxies.sync(meshes),
    setProxyBoxesVisible: (visible) => proxies.setVisible(visible),
    addActorMarker(rgb) {
      const mesh = addUnlitSphere(engine, scene, ACTOR_MARKER_DIAMETER, unlit(rgb));
      let shown = true;
      return {
        place(position) {
          if (shown !== (position !== null)) {
            shown = position !== null;
            setMeshVisible(mesh, shown);
          }
          if (position) place(mesh, position);
        },
      };
    },
    setMarkerScale: (scale) => marker.scaling.set(scale, scale, scale),
    frameOrbit(pose) {
      panel.setTarget(pose.target);
      camera.alpha = pose.alpha;
      camera.beta = pose.beta;
      camera.radius = pose.radius;
    },
    setCamera(pose, nextFollow) {
      applyView(nextFollow);
      const birdview = pose !== null && !follow;
      for (const mesh of [marker, frustum, cone]) setMeshVisible(mesh, birdview);
      if (!pose) return;
      if (follow) {
        // First person: the viewer *is* the camera.
        followCam.position.set(...pose.position);
        followCam.target.set(...pose.tip);
        followCam.fov = pose.fov;
        return;
      }
      place(marker, pose.position);
      updateLineSystem(engine, frustum, { lines: [[vec3(...pose.position), vec3(...pose.tip)]] });
      const t = coneTransform(pose);
      place(cone, t.position);
      cone.rotationQuaternion.set(...t.rotation);
      cone.scaling.set(...t.scaling);
    },
    setPersistentMarks: (segments) => persistent.set(segments),
    setTrails(rays, hits) {
      trailRays.set(rays);
      trailHits.set(hits);
    },
    setGlow(g) {
      setMeshVisible(glow, g !== null);
      if (!g) return;
      glow.scaling.set(g.scale, g.scale, g.scale);
      place(glow, g.position);
      glowMat.alpha = g.alpha;
      markMaterialUboDirty(glowMat);
    },
    project(point) {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const active = scene.camera ?? camera;
      if (w === 0 || h === 0) return { x: 0, y: 0, visible: false };
      const bw = canvas.width || w;
      const bh = canvas.height || h;
      const p = projectWorldToScreen(
        vec3(...point),
        getViewMatrix(active),
        getViewProjectionMatrix(active, w / h),
        {
          viewport: { x: 0, y: 0, width: bw, height: bh },
          backingWidth: bw,
          backingHeight: bh,
          cssWidth: w,
          cssHeight: h,
        },
      );
      return { x: p.cssX, y: p.cssY, visible: !p.behindCamera };
    },
    zoom: (factor) => {
      if (!follow) panel.zoom(factor);
    },
    async loadModel(file) {
      const { loadSceneBackdrop } = await import("@uptimizr/replay/babylon-lite");
      const backdrop = await loadSceneBackdrop(scene, file);
      panel.invalidate();
      return {
        meshCount: backdrop.meshes.length,
        dispose() {
          backdrop.dispose();
          panel.invalidate();
        },
      };
    },
    start(loop) {
      panel.onTick((now) => {
        if (loop.beforeFrame(now)) panel.invalidate();
      });
      panel.afterRender(loop.afterRender);
    },
    dispose: () => panel.dispose(),
  };
};
