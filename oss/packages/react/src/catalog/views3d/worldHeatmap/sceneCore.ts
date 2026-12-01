// World heatmap on Babylon core (WebGL): the fallback backend for browsers
// without a WebGPU adapter. Loaded only through a dynamic import, and only when
// `detectRenderBackend()` resolves to "core", so it never weighs on a WebGPU
// browser or on initial load.

import { Engine } from "@babylonjs/core/Engines/engine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { Vector3, Color3, Color4 } from "@babylonjs/core/Maths/math.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
// Side-effect: augments Mesh.prototype with thinInstance* methods.
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
// Side-effect: registers Babylon's `Ray` so `scene.pick()` (hover overlay)
// works; deep imports tree-shake it out otherwise.
import "@babylonjs/core/Culling/ray.js";

import { PANEL_ENGINE_OPTIONS } from "../../lib/engineOptions";
import {
  attachDoubleClickFocus,
  disableWheelZoom,
  resetFocus,
  stepZoom,
} from "../../lib/orbitZoom";
import { renderOnDemand } from "../../lib/renderOnDemand";
import { attachMeshHover } from "../../lib/sceneHover";
import {
  applyMarkerZoom,
  buildProxyMatrices,
  buildVoxelBuffers,
  CLEAR_RGBA,
  frameHeatmap,
  HOME_ALPHA,
  HOME_BETA,
  homeRadius,
  markerBaseSize,
  markerFitScale,
  markerZoom,
  PROXY_ALPHA,
  PROXY_RGB,
  proxySignature,
  type VoxelBuffers,
} from "./model";
import type { BuildWorldHeatmapScene } from "./types";

export const buildWorldHeatmapScene: BuildWorldHeatmapScene = async (inputs) => {
  const { canvas, inputTarget, cellSize, markerShape, data, onHover } = inputs;
  const d0 = data();
  const framing = frameHeatmap(d0.voxels, d0.proxyMeshes, cellSize);
  const center = new Vector3(...framing.center);

  const engine = new Engine(canvas, true, PANEL_ENGINE_OPTIONS);
  const scene = new Scene(engine);
  scene.clearColor = new Color4(...CLEAR_RGBA);

  const camera = new ArcRotateCamera(
    "world-cam",
    HOME_ALPHA,
    HOME_BETA,
    homeRadius(framing),
    center,
    scene,
  );
  camera.attachControl(canvas, true);
  disableWheelZoom(camera);
  const home = { target: center, alpha: camera.alpha, beta: camera.beta, radius: camera.radius };
  new HemisphericLight("world-light", new Vector3(0.4, 1, 0.3), scene);

  const fitScale = markerFitScale(framing, cellSize);
  const baseRadius = camera.radius;
  const size = markerBaseSize(cellSize);
  const marker =
    markerShape === "cube"
      ? MeshBuilder.CreateBox("world-voxel", { size }, scene)
      : MeshBuilder.CreateSphere("world-voxel", { diameter: size, segments: 6 }, scene);
  const mat = new StandardMaterial("world-voxel-mat", scene);
  mat.diffuseColor = new Color3(1, 1, 1);
  mat.specularColor = new Color3(0, 0, 0);
  marker.material = mat;

  let buffers: VoxelBuffers | null = null;
  let lastZoom = -1;
  const applyZoomScale = () => {
    if (!buffers || buffers.count === 0) return;
    const zoom = markerZoom(camera.radius, baseRadius);
    if (Math.abs(zoom - lastZoom) < 0.01) return;
    lastZoom = zoom;
    applyMarkerZoom(buffers, zoom);
    marker.thinInstanceBufferUpdated("matrix");
  };
  scene.onBeforeRenderObservable.add(applyZoomScale);

  const syncVoxels = () => {
    const { voxels, voxelLabels } = data();
    if (voxels.length === 0) {
      buffers = null;
      marker.isVisible = false;
      return;
    }
    buffers = buildVoxelBuffers(voxels, cellSize, fitScale);
    marker.isVisible = true;
    // Per-voxel hover labels (#145) are opt-in: only then are markers pickable.
    marker.isPickable = Boolean(voxelLabels);
    marker.thinInstanceEnablePicking = Boolean(voxelLabels);
    marker.metadata = voxelLabels ? { hoverLabels: voxelLabels } : null;
    marker.thinInstanceSetBuffer("matrix", buffers.matrices, 16, false);
    marker.thinInstanceSetBuffer("color", buffers.colors, 4, true);
    lastZoom = -1;
    applyZoomScale();
  };

  // Faint wireframe backdrop: one thin-instanced unit box per proxy AABB,
  // rebuilt only when the scene geometry itself changes.
  let proxyBox: Mesh | null = null;
  let proxySig = "\u0000";
  const syncProxy = () => {
    const proxies = data().proxyMeshes;
    const sig = proxySignature(proxies);
    if (sig === proxySig) return;
    proxySig = sig;
    if (proxyBox) {
      proxyBox.dispose(false, true);
      proxyBox = null;
    }
    if (proxies.length === 0) return;
    proxyBox = MeshBuilder.CreateBox("scene-proxy", { size: 1 }, scene);
    const proxyMat = new StandardMaterial("scene-proxy-mat", scene);
    proxyMat.wireframe = true;
    proxyMat.disableLighting = true;
    proxyMat.emissiveColor = new Color3(...PROXY_RGB);
    proxyMat.alpha = PROXY_ALPHA;
    proxyBox.material = proxyMat;
    proxyBox.isPickable = true;
    proxyBox.thinInstanceEnablePicking = true;
    // Per-instance hover labels so hovering a proxy box names the mesh (#123).
    proxyBox.metadata = { hoverLabels: proxies.map((m) => m.name) };
    proxyBox.thinInstanceSetBuffer("matrix", buildProxyMatrices(proxies), 16, true);
  };

  syncProxy();
  syncVoxels();

  const rendering = renderOnDemand(engine, scene, inputTarget);
  const onResize = () => engine.resize();
  window.addEventListener("resize", onResize);
  const detachHover = attachMeshHover(scene, canvas, onHover);
  const detachFocus = attachDoubleClickFocus(scene, canvas, camera);

  return {
    sync() {
      syncProxy();
      syncVoxels();
      rendering.invalidate();
    },
    zoom: (factor) => stepZoom(camera, factor),
    resetView: () => resetFocus(camera, home),
    dispose() {
      window.removeEventListener("resize", onResize);
      detachHover();
      detachFocus();
      scene.dispose();
      rendering.dispose();
      engine.dispose();
    },
  };
};
