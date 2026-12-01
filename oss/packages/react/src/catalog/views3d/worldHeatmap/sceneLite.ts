// World heatmap on Babylon Lite (WebGPU): the default backend. Loaded only
// through a dynamic import once `detectRenderBackend()` resolves to "lite".
//
// Differences from the core backend, all invisible to the viewer:
// - Lite has no wireframe material, so the proxy backdrop is a thin-instanced
//   wireframe line system (`createLiteProxyBackdrop`) at the core backend's 35%
//   alpha. It draws each box's 12 edges, without core's face diagonals.
// - Hover and double-click focus pick analytically against the panel's own
//   data (marker spheres, proxy AABBs) instead of through the engine, since
//   Lite's mesh picker is an async GPU readback.

import {
  addToScene,
  createBox,
  createSphere,
  createStandardMaterial,
  flushThinInstances,
  setMeshVisible,
  setThinInstanceColors,
  setThinInstanceCount,
  setThinInstances,
} from "@babylonjs/lite";
import type { Mesh } from "@babylonjs/lite";

import { NearestHit, pickProxies, raySphere, type PickRay } from "../../lib/rayPick";
import { createLitePanel } from "../../render/litePanel";
import { attachLitePicking } from "../../render/litePicking";
import { createLiteProxyBackdrop } from "../../render/liteProxyBackdrop";
import {
  applyMarkerZoom,
  buildVoxelBuffers,
  CLEAR_RGBA,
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
  const panel = await createLitePanel({ canvas, inputTarget, home, clearColor: CLEAR_RGBA });
  const { engine, scene, camera } = panel;

  const fitScale = markerFitScale(framing, cellSize);
  const size = markerBaseSize(cellSize);
  const marker: Mesh =
    markerShape === "cube"
      ? createBox(engine, size)
      : createSphere(engine, { diameter: size, segments: 6 });
  marker.name = "world-voxel";
  marker.pickable = false;
  const mat = createStandardMaterial();
  mat.diffuseColor = [1, 1, 1];
  mat.specularColor = [0, 0, 0];
  marker.material = mat;
  addToScene(scene, marker);

  let buffers: VoxelBuffers | null = null;
  let lastZoom = -1;
  const applyZoomScale = () => {
    if (!buffers || buffers.count === 0) return;
    const zoom = markerZoom(camera.radius, home.radius);
    if (Math.abs(zoom - lastZoom) < 0.01) return;
    lastZoom = zoom;
    applyMarkerZoom(buffers, zoom);
    setThinInstances(marker, buffers.matrices, buffers.count);
    flushThinInstances(marker);
  };
  panel.beforeFrame(applyZoomScale);

  const syncVoxels = () => {
    const { voxels } = data();
    if (voxels.length === 0) {
      // Only a marker that already has instances can be emptied: on a fresh one
      // `setThinInstanceCount` is a no-op and `flushThinInstances` would throw,
      // which is what an empty panel (no data yet) runs into on its first build.
      if (buffers) {
        setThinInstanceCount(marker, 0);
        flushThinInstances(marker);
      }
      buffers = null;
      setMeshVisible(marker, false);
      return;
    }
    buffers = buildVoxelBuffers(voxels, cellSize, fitScale);
    lastZoom = markerZoom(camera.radius, home.radius);
    applyMarkerZoom(buffers, lastZoom);
    // Matrices first: they set the instance count the colors are sized against.
    setThinInstances(marker, buffers.matrices, buffers.count);
    setThinInstanceColors(marker, buffers.colors);
    flushThinInstances(marker);
    setMeshVisible(marker, true);
  };

  const backdrop = createLiteProxyBackdrop(panel);
  const syncProxy = () => backdrop.sync(data().proxyMeshes);

  syncProxy();
  syncVoxels();

  // --- picking ------------------------------------------------------------------
  /**
   * Nearest marker or proxy box under the ray. Markers count only when
   * `withVoxels` (hover: only when the host supplied per-voxel labels, as on the
   * core backend). A marker hit with no label still occludes what is behind it.
   */
  const pick = (ray: PickRay, withVoxels: boolean): NearestHit => {
    const nearest = new NearestHit();
    const { proxyMeshes, voxelLabels } = data();
    if (withVoxels && buffers) {
      const { centers, matrices, count } = buffers;
      for (let i = 0; i < count; i++) {
        const radius = (matrices[i * 16]! * size) / 2;
        nearest.consider(
          raySphere(ray, centers[i * 3]!, centers[i * 3 + 1]!, centers[i * 3 + 2]!, radius),
          voxelLabels?.[i] ?? null,
        );
      }
    }
    pickProxies(ray, proxyMeshes, nearest);
    return nearest;
  };
  const detachPicking = attachLitePicking(panel, canvas, {
    hover: (ray) => pick(ray, Boolean(data().voxelLabels)),
    focus: (ray) => pick(ray, true),
    onHover,
  });

  return {
    sync() {
      syncProxy();
      syncVoxels();
      panel.invalidate();
    },
    zoom: (factor) => panel.zoom(factor),
    resetView: () => panel.resetView(),
    dispose() {
      detachPicking();
      panel.dispose();
    },
  };
};
