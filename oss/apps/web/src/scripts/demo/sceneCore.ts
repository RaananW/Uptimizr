// The hero demo on Babylon core (WebGL): the fallback for browsers without a
// WebGPU adapter. Loaded only through a dynamic import, and only when the demo
// falls back to core.

import {
  Engine,
  Scene,
  ArcRotateCamera,
  HemisphericLight,
  Vector3,
  Color4,
  Color3,
  MeshBuilder,
  StandardMaterial,
  RegisterStandardEngineExtensions,
  RegisterStandardMaterial,
  RegisterLinesMesh,
  RegisterThinInstanceMesh,
  type Mesh,
} from "@babylonjs/core/pure";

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
  type Rgb,
  type TabView,
  type V3,
} from "./layout.js";
import type { BuildDemoScene } from "./types.js";

// The pure barrel ships zero side effects, so the runtime registrations the demo
// relies on must be activated explicitly: engine extensions (alpha blending,
// uniform buffers, render targets), the default StandardMaterial, line meshes,
// and the Mesh thin-instance buffers used by every tab. All are safe to call once.
RegisterStandardEngineExtensions();
RegisterStandardMaterial();
RegisterLinesMesh();
RegisterThinInstanceMesh();

const v3 = (p: V3) => new Vector3(p[0], p[1], p[2]);

export const buildDemoScene: BuildDemoScene = async (canvas, { reduced }) => {
  const engine = new Engine(canvas, true, { preserveDrawingBuffer: false, stencil: false }, true);
  const scene = new Scene(engine);
  scene.clearColor = new Color4(...CLEAR_RGBA);

  const camera = new ArcRotateCamera(
    "demo-cam",
    CAMERA.alpha,
    CAMERA.beta,
    CAMERA.radius,
    Vector3.Zero(),
    scene,
  );
  camera.attachControl(canvas, true);
  // Drop mouse-wheel zoom so scrolling the page past the demo never zooms the scene.
  camera.inputs.removeByType("ArcRotateCameraMouseWheelInput");
  camera.pinchDeltaPercentage = 0.01;
  camera.lowerBetaLimit = CAMERA.lowerBetaLimit;
  camera.upperBetaLimit = CAMERA.upperBetaLimit;

  const light = new HemisphericLight("demo-light", v3(LIGHT.direction), scene);
  light.intensity = LIGHT.intensity;
  light.groundColor = new Color3(...LIGHT.ground);

  const unlit = (name: string, rgb: Rgb, alpha = 1) => {
    const mat = new StandardMaterial(name, scene);
    mat.disableLighting = true;
    mat.emissiveColor = new Color3(...rgb);
    mat.alpha = alpha;
    return mat;
  };
  const wire = (mesh: Mesh, rgb: Rgb, alpha: number) => {
    const mat = unlit(`${mesh.name}-mat`, rgb, alpha);
    mat.wireframe = true;
    mesh.material = mat;
    mesh.isPickable = false;
    return mesh;
  };
  const proxyBoxes = (name: string) => {
    const box = wire(
      MeshBuilder.CreateBox(name, { size: 1 }, scene),
      PROXY_RGBA.slice(0, 3) as Rgb,
      PROXY_RGBA[3],
    );
    box.thinInstanceSetBuffer("matrix", proxyMatrices().matrices, 16, true);
    return box;
  };
  const sphere = (name: string, diameter: number, segments: number) => {
    const mesh = MeshBuilder.CreateSphere(name, { diameter, segments }, scene);
    mesh.isPickable = false;
    return mesh;
  };

  // --- View dome ---------------------------------------------------------------
  const dome = domeLayout();
  const domeTab: Mesh[] = [];
  domeTab.push(wire(sphere("dome", dome.domeDiameter, 20), DOME_RGB, dome.domeAlpha));
  const horizon = MeshBuilder.CreateLines("dome-horizon", { points: dome.horizon.map(v3) }, scene);
  horizon.color = new Color3(...dome.horizonRgb);
  const forward = MeshBuilder.CreateLines("dome-forward", { points: dome.forward.map(v3) }, scene);
  forward.color = new Color3(...dome.forwardRgb);
  const domeMarker = MeshBuilder.CreateBox("dome-marker", { size: 1 }, scene);
  const domeMarkerMat = unlit("dome-marker-mat", [1, 1, 1]);
  domeMarkerMat.specularColor = new Color3(0, 0, 0);
  domeMarker.material = domeMarkerMat;
  domeMarker.isPickable = false;
  domeMarker.thinInstanceSetBuffer("matrix", dome.markers.matrices, 16, true);
  domeMarker.thinInstanceSetBuffer("color", dome.markers.colors, 4, true);
  domeTab.push(horizon, forward, domeMarker);

  // --- Click rays --------------------------------------------------------------
  const rays = raysLayout();
  const raysTab: Mesh[] = [proxyBoxes("cr-proxy")];
  const rayLines = MeshBuilder.CreateLineSystem(
    "cr-lines",
    {
      lines: rays.segments.map((s) => [v3(s.a), v3(s.b)]),
      colors: rays.segments.map((s) => {
        const c = new Color4(...s.rgba);
        return [c, c];
      }),
      useVertexAlpha: true,
    },
    scene,
  );
  rayLines.isPickable = false;
  const eye = sphere("cr-eye", rays.eyeDiameter, 6);
  eye.material = unlit("cr-eye-mat", rays.eyeRgb);
  eye.thinInstanceSetBuffer("matrix", rays.eyes.matrices, 16, true);
  raysTab.push(rayLines, eye);

  // --- Flow Sankey -------------------------------------------------------------
  const flow = flowLayout();
  const flowTab: Mesh[] = [];
  const srcMat = unlit("flow-src", flow.sourceRgb);
  const tgtMat = unlit("flow-tgt", flow.targetRgb);
  flow.sources.forEach((p, i) => {
    const s = sphere(`flow-src-${i}`, flow.sourceDiameter, 6);
    s.position = v3(p);
    s.material = srcMat;
    flowTab.push(s);
  });
  flow.targets.forEach((p, i) => {
    const t = sphere(`flow-tgt-${i}`, flow.targetDiameter, 8);
    t.position = v3(p);
    t.material = tgtMat;
    flowTab.push(t);
  });
  flow.tubes.forEach((link, i) => {
    const tube = MeshBuilder.CreateTube(
      `flow-link-${i}`,
      { path: link.path.map(v3), radius: link.radius, tessellation: 8, cap: 0 },
      scene,
    );
    tube.material = unlit(`flow-link-mat-${i}`, link.rgb, link.alpha);
    tube.isPickable = false;
    flowTab.push(tube);
  });
  const flowDome = wire(sphere("flow-dome", flow.dome.diameter, 20), DOME_RGB, flow.dome.alpha);
  flowDome.position = v3(flow.dome.center);
  flowTab.push(flowDome);

  // --- World heatmap -----------------------------------------------------------
  const world = worldLayout();
  const voxel = sphere("world-voxel", world.markerDiameter, 6);
  const voxelMat = new StandardMaterial("world-voxel-mat", scene);
  voxelMat.specularColor = new Color3(0, 0, 0);
  voxelMat.emissiveColor = new Color3(0.12, 0.12, 0.12);
  voxel.material = voxelMat;
  voxel.thinInstanceSetBuffer("matrix", world.voxels.matrices, 16, true);
  voxel.thinInstanceSetBuffer("color", world.voxels.colors, 4, true);
  const worldTab: Mesh[] = [proxyBoxes("world-proxy"), voxel];

  const tabs: { meshes: Mesh[]; view: TabView }[] = [
    { meshes: domeTab, view: dome.view },
    { meshes: raysTab, view: rays.view },
    { meshes: flowTab, view: flow.view },
    { meshes: worldTab, view: world.view },
  ];
  for (const tab of tabs) for (const m of tab.meshes) m.setEnabled(false);

  let active: (typeof tabs)[number] | null = null;
  engine.runRenderLoop(() => {
    if (active && !reduced) camera.alpha += active.view.spin;
    scene.render();
  });
  const onResize = (): void => engine.resize();
  window.addEventListener("resize", onResize);

  return {
    show(index) {
      const next = tabs[index];
      if (!next || next === active) return;
      if (active) for (const m of active.meshes) m.setEnabled(false);
      active = next;
      for (const m of next.meshes) m.setEnabled(true);
      const { view } = next;
      camera.lowerRadiusLimit = view.lowerRadius;
      camera.upperRadiusLimit = view.upperRadius;
      camera.target.copyFrom(v3(view.target));
      camera.radius = view.radius;
      camera.alpha = view.alpha;
      camera.beta = view.beta;
    },
    dispose() {
      window.removeEventListener("resize", onResize);
      engine.stopRenderLoop();
      scene.dispose();
      engine.dispose();
    },
  };
};
