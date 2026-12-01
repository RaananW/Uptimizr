// The hero demo on Babylon Lite (WebGPU): the default backend. Loaded only
// through a dynamic import once the browser reports a WebGPU adapter.
//
// Lite has no wireframe material, so the proxy boxes and reference domes are line
// systems of their edges: box outlines, and the latitude and longitude lines of
// the sphere (without the triangle diagonals core's wireframe draws).

import {
  addToScene,
  attachControl,
  createArcRotateCamera,
  createBox,
  createEngine,
  createHemisphericLight,
  createLines,
  createLineSystem,
  createSceneContext,
  createSphere,
  createStandardMaterial,
  createTube,
  disposeEngine,
  disposeScene,
  flushThinInstances,
  registerScene,
  renderFrame,
  resizeEngine,
  setMeshVisible,
  setThinInstanceColors,
  setThinInstances,
  unregisterScene,
  vec3,
} from "@babylonjs/lite";
import type { Color4, EngineContext, Mesh, StandardMaterialProps, Vec3 } from "@babylonjs/lite";

import {
  CAMERA,
  CLEAR_RGBA,
  DOME_RGB,
  LIGHT,
  PROXY_RGBA,
  domeLayout,
  flowLayout,
  proxyMatrices,
  raysLayout,
  worldLayout,
  type Instances,
  type Rgb,
  type TabView,
  type V3,
} from "./layout.js";
import type { BuildDemoScene } from "./types.js";

const toVec = (p: V3): Vec3 => vec3(p[0], p[1], p[2]);
const rgba = (rgb: Rgb, a = 1): Color4 => ({ r: rgb[0], g: rgb[1], b: rgb[2], a });

/** An unlit material (Lite shades emissive × diffuse when unlit, so diffuse is white). */
function unlit(rgb: Rgb, alpha = 1): StandardMaterialProps {
  const mat = createStandardMaterial();
  mat.disableLighting = true;
  mat.diffuseColor = [1, 1, 1];
  mat.specularColor = [0, 0, 0];
  mat.emissiveColor = [rgb[0], rgb[1], rgb[2]];
  mat.alpha = alpha;
  return mat;
}

/** The 12 edges of a unit box centered on the origin. */
function unitBoxEdges(): Vec3[][] {
  const h = 0.5;
  const c = (x: number, y: number, z: number) => vec3(x * h, y * h, z * h);
  const lines: Vec3[][] = [];
  for (const s of [-1, 1]) {
    for (const t of [-1, 1]) {
      lines.push([c(-1, s, t), c(1, s, t)]);
      lines.push([c(s, -1, t), c(s, 1, t)]);
      lines.push([c(s, t, -1), c(s, t, 1)]);
    }
  }
  return lines;
}

/**
 * The latitude and longitude lines of a sphere, matching the vertex grid of
 * Babylon's `CreateSphere` with `segments` (2 + segments rings of quads, twice
 * that many around).
 */
function sphereWire(diameter: number, segments: number, center: V3 = [0, 0, 0]): Vec3[][] {
  const r = diameter / 2;
  const rings = 2 + segments;
  const around = 2 * rings;
  const at = (z: number, y: number): Vec3 => {
    const polar = (Math.PI * z) / rings;
    const azimuth = (2 * Math.PI * y) / around;
    return vec3(
      center[0] + r * Math.sin(polar) * Math.cos(azimuth),
      center[1] + r * Math.cos(polar),
      center[2] + r * Math.sin(polar) * Math.sin(azimuth),
    );
  };
  const lines: Vec3[][] = [];
  for (let z = 1; z < rings; z++) {
    const ring: Vec3[] = [];
    for (let y = 0; y <= around; y++) ring.push(at(z, y));
    lines.push(ring);
  }
  for (let y = 0; y < around; y++) {
    const meridian: Vec3[] = [];
    for (let z = 0; z <= rings; z++) meridian.push(at(z, y));
    lines.push(meridian);
  }
  return lines;
}

function instance(
  mesh: Mesh,
  set: { count: number; matrices: Float32Array },
  colors?: Float32Array,
) {
  // Matrices first: they set the instance count the colors are sized against.
  setThinInstances(mesh, set.matrices, set.count);
  if (colors) setThinInstanceColors(mesh, colors);
  flushThinInstances(mesh);
}

function proxyBoxes(engine: EngineContext): Mesh {
  const [r, g, b, a] = PROXY_RGBA;
  const mesh = createLineSystem(engine, {
    name: "proxy-boxes",
    lines: unitBoxEdges(),
    color: { r, g, b, a },
    useThinInstances: true,
  });
  instance(mesh, proxyMatrices());
  return mesh;
}

function coloredMarkers(mesh: Mesh, markers: Instances, material: StandardMaterialProps): Mesh {
  mesh.material = material;
  instance(mesh, markers, markers.colors);
  return mesh;
}

export const buildDemoScene: BuildDemoScene = async (canvas, { reduced }) => {
  const engine = await createEngine(canvas);
  try {
    return await start(engine, canvas, reduced);
  } catch (err) {
    disposeEngine(engine);
    throw err;
  }
};

async function start(engine: EngineContext, canvas: HTMLCanvasElement, reduced: boolean) {
  const scene = createSceneContext(engine);
  const [cr, cg, cb, ca] = CLEAR_RGBA;
  scene.clearColor = { r: cr, g: cg, b: cb, a: ca };
  const camera = createArcRotateCamera(CAMERA.alpha, CAMERA.beta, CAMERA.radius, vec3(0, 0, 0));
  camera.lowerBetaLimit = CAMERA.lowerBetaLimit;
  camera.upperBetaLimit = CAMERA.upperBetaLimit;
  scene.camera = camera;
  addToScene(scene, camera);
  const light = createHemisphericLight(LIGHT.direction, LIGHT.intensity);
  light.groundColor = LIGHT.ground;
  addToScene(scene, light);

  const add = (mesh: Mesh): Mesh => {
    mesh.pickable = false;
    addToScene(scene, mesh);
    return mesh;
  };

  // --- View dome ---------------------------------------------------------------
  const dome = domeLayout();
  const domeTab = [
    add(
      createLineSystem(engine, {
        lines: sphereWire(dome.domeDiameter, 20),
        color: rgba(DOME_RGB, dome.domeAlpha),
      }),
    ),
    add(createLines(engine, { points: dome.horizon.map(toVec), color: rgba(dome.horizonRgb) })),
    add(createLines(engine, { points: dome.forward.map(toVec), color: rgba(dome.forwardRgb) })),
    // White unlit material: the instance colors give the heat ramp exactly.
    add(coloredMarkers(createBox(engine, 1), dome.markers, unlit([1, 1, 1]))),
  ];

  // --- Click rays --------------------------------------------------------------
  const rays = raysLayout();
  const eye = createSphere(engine, { diameter: rays.eyeDiameter, segments: 6 });
  eye.material = unlit(rays.eyeRgb);
  instance(eye, rays.eyes);
  const raysTab = [
    add(proxyBoxes(engine)),
    add(
      createLineSystem(engine, {
        lines: rays.segments.map((s) => [toVec(s.a), toVec(s.b)]),
        colors: rays.segments.map((s) => {
          const c = { r: s.rgba[0], g: s.rgba[1], b: s.rgba[2], a: s.rgba[3] };
          return [c, c];
        }),
        useVertexAlpha: true,
      }),
    ),
    add(eye),
  ];

  // --- Flow Sankey -------------------------------------------------------------
  const flow = flowLayout();
  const flowTab: Mesh[] = [];
  const srcMat = unlit(flow.sourceRgb);
  const tgtMat = unlit(flow.targetRgb);
  const ball = (p: V3, diameter: number, segments: number, material: StandardMaterialProps) => {
    const mesh = createSphere(engine, { diameter, segments });
    mesh.position.set(p[0], p[1], p[2]);
    mesh.material = material;
    flowTab.push(add(mesh));
  };
  for (const p of flow.sources) ball(p, flow.sourceDiameter, 6, srcMat);
  for (const p of flow.targets) ball(p, flow.targetDiameter, 8, tgtMat);
  for (const link of flow.tubes) {
    const tube = createTube(engine, {
      path: link.path.map(toVec),
      radius: link.radius,
      tessellation: 8,
      cap: 0,
    });
    tube.material = unlit(link.rgb, link.alpha);
    flowTab.push(add(tube));
  }
  flowTab.push(
    add(
      createLineSystem(engine, {
        lines: sphereWire(flow.dome.diameter, 20, flow.dome.center),
        color: rgba(DOME_RGB, flow.dome.alpha),
      }),
    ),
  );

  // --- World heatmap -----------------------------------------------------------
  const world = worldLayout();
  const voxelMat = createStandardMaterial();
  voxelMat.diffuseColor = [1, 1, 1];
  voxelMat.specularColor = [0, 0, 0];
  voxelMat.emissiveColor = [0.12, 0.12, 0.12];
  const worldTab = [
    add(proxyBoxes(engine)),
    add(
      coloredMarkers(
        createSphere(engine, { diameter: world.markerDiameter, segments: 6 }),
        world.voxels,
        voxelMat,
      ),
    ),
  ];

  const tabs: { meshes: Mesh[]; view: TabView }[] = [
    { meshes: domeTab, view: dome.view },
    { meshes: raysTab, view: rays.view },
    { meshes: flowTab, view: flow.view },
    { meshes: worldTab, view: world.view },
  ];
  for (const tab of tabs) for (const m of tab.meshes) setMeshVisible(m, false);

  // Register before attaching any listener, so a failure here leaves nothing behind.
  await registerScene(scene);
  const detachControl = attachControl(camera, canvas, scene);
  // Lite's orbit controls zoom on wheel and call preventDefault, which would hijack
  // page scroll over the hero. Stop the event before it reaches the canvas; the
  // page still scrolls.
  const wheelHost = canvas.parentElement ?? canvas;
  const stopWheel = (e: WheelEvent) => {
    if (e.target === canvas) e.stopPropagation();
  };
  wheelHost.addEventListener("wheel", stopWheel, { capture: true, passive: true });

  let active: (typeof tabs)[number] | null = null;
  let raf = 0;
  let last = -1;
  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    const delta = last < 0 ? 0 : Math.min(now - last, 100);
    last = now;
    if (active && !reduced) camera.alpha += active.view.spin;
    resizeEngine(engine);
    renderFrame(engine, delta);
  };
  raf = requestAnimationFrame(tick);

  return {
    show(index: number) {
      const next = tabs[index];
      if (!next || next === active) return;
      if (active) for (const m of active.meshes) setMeshVisible(m, false);
      active = next;
      for (const m of next.meshes) setMeshVisible(m, true);
      const { view } = next;
      camera.lowerRadiusLimit = view.lowerRadius;
      camera.upperRadiusLimit = view.upperRadius;
      camera.target.x = view.target[0];
      camera.target.y = view.target[1];
      camera.target.z = view.target[2];
      camera.radius = view.radius;
      camera.alpha = view.alpha;
      camera.beta = view.beta;
    },
    dispose() {
      cancelAnimationFrame(raf);
      wheelHost.removeEventListener("wheel", stopWheel, { capture: true });
      detachControl();
      unregisterScene(scene);
      disposeScene(scene);
      disposeEngine(engine);
    },
  };
}
