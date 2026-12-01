// World heatmap on Babylon core (WebGL): the fallback backend for browsers
// without a WebGPU adapter. Loaded only through a dynamic import, and only when
// `detectRenderBackend()` resolves to "core", so it never weighs on a WebGPU
// browser or on initial load.

import { Color3 } from "@babylonjs/core/Maths/math.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";

import { createCorePanel } from "../../render/corePanel";
import { createCoreProxyBackdrop } from "../../render/coreProxyBackdrop";
import {
  applyMarkerZoom,
  buildVoxelBuffers,
  frameHeatmap,
  HOME_ALPHA,
  HOME_BETA,
  homeRadius,
  markerBaseSize,
  markerFitScale,
  markerZoom,
  type VoxelBuffers,
} from "./model";
import type { BuildWorldHeatmapScene } from "./types";

export const buildWorldHeatmapScene: BuildWorldHeatmapScene = async (inputs) => {
  const { canvas, inputTarget, cellSize, markerShape, data, onHover } = inputs;
  const d0 = data();
  const framing = frameHeatmap(d0.voxels, d0.proxyMeshes, cellSize);
  const home = {
    target: framing.center,
    alpha: HOME_ALPHA,
    beta: HOME_BETA,
    radius: homeRadius(framing),
  };
  const panel = createCorePanel({ canvas, inputTarget, home, name: "world", onHover });
  const { scene, camera } = panel;

  const fitScale = markerFitScale(framing, cellSize);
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
    const zoom = markerZoom(camera.radius, home.radius);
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

  const backdrop = createCoreProxyBackdrop(scene);
  backdrop.sync(d0.proxyMeshes);
  syncVoxels();

  return {
    sync() {
      backdrop.sync(data().proxyMeshes);
      syncVoxels();
      panel.invalidate();
    },
    zoom: (factor) => panel.zoom(factor),
    resetView: () => panel.resetView(),
    dispose: () => panel.dispose(),
  };
};
