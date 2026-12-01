// World heatmap on Babylon Lite (WebGPU): the default backend. Loaded only
// through a dynamic import once `detectRenderBackend()` resolves to "lite".
//
// Differences from the core backend, all invisible to the viewer:
// - Lite has no wireframe material, so the proxy backdrop is a thin-instanced
//   wireframe line system (`createWireframe`) of a unit box, at the core
//   backend's 35% alpha. It draws the box's 12 edges, without the face diagonals
//   of core's triangle wireframe.
// - Hover and double-click focus pick analytically against the panel's own
//   data (marker spheres, proxy AABBs) instead of through the engine, since
//   Lite's mesh picker is an async GPU readback.

import {
  addToScene,
  createBox,
  createBoxData,
  createSphere,
  createStandardMaterial,
  flushThinInstances,
  removeFromScene,
  setMeshVisible,
  setThinInstanceColors,
  setThinInstanceCount,
  setThinInstances,
} from "@babylonjs/lite";
import type { Mesh } from "@babylonjs/lite";

import { pointAt, rayAabb, raySphere, type PickRay } from "../../lib/rayPick";
import type { HoverTip } from "../../lib/sceneHover";
import { createLitePanel } from "../../render/litePanel";
import { createWireframe } from "../../render/liteWireframe";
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

/** The proxy wireframe color: core's translucent wireframe, blended the same way. */
const PROXY_LINE_COLOR = { r: PROXY_RGB[0], g: PROXY_RGB[1], b: PROXY_RGB[2], a: PROXY_ALPHA };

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
      buffers = null;
      setThinInstanceCount(marker, 0);
      flushThinInstances(marker);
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

  let proxyLines: Mesh | null = null;
  let proxySig = "\u0000";
  const syncProxy = () => {
    const proxies = data().proxyMeshes;
    const sig = proxySignature(proxies);
    if (sig === proxySig) return;
    proxySig = sig;
    if (proxyLines) {
      removeFromScene(scene, proxyLines);
      proxyLines = null;
    }
    if (proxies.length === 0) return;
    proxyLines = createWireframe(engine, createBoxData(1), {
      name: "scene-proxy",
      color: PROXY_LINE_COLOR,
      useThinInstances: true,
    });
    setThinInstances(proxyLines, buildProxyMatrices(proxies), proxies.length);
    flushThinInstances(proxyLines);
    addToScene(scene, proxyLines);
  };

  syncProxy();
  syncVoxels();

  // --- picking ------------------------------------------------------------------
  type Hit = { label: string | null; point: [number, number, number] };
  /**
   * Nearest marker or proxy box under the ray. Markers count only when
   * `withVoxels` (hover: only when the host supplied per-voxel labels, as on the
   * core backend). A marker hit with no label still occludes what is behind it.
   */
  const pick = (ray: PickRay, withVoxels: boolean): Hit | null => {
    let bestT = Infinity;
    let label: string | null = null;
    const { proxyMeshes, voxelLabels } = data();
    if (withVoxels && buffers) {
      const { centers, matrices, count } = buffers;
      for (let i = 0; i < count; i++) {
        const radius = (matrices[i * 16]! * size) / 2;
        const t = raySphere(ray, centers[i * 3]!, centers[i * 3 + 1]!, centers[i * 3 + 2]!, radius);
        if (t !== null && t < bestT) {
          bestT = t;
          label = voxelLabels?.[i] ?? null;
        }
      }
    }
    for (const m of proxyMeshes) {
      const t = rayAabb(ray, m.aabb);
      if (t !== null && t < bestT) {
        bestT = t;
        label = m.name;
      }
    }
    return Number.isFinite(bestT) ? { label, point: pointAt(ray, bestT) } : null;
  };

  let hoverFrame = 0;
  let lastLabel: string | null = null;
  const onMove = (ev: PointerEvent) => {
    const x = ev.offsetX;
    const y = ev.offsetY;
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      const ray = panel.rayAt(x, y);
      const hit = ray ? pick(ray, Boolean(data().voxelLabels)) : null;
      const label = hit?.label ?? null;
      if (label) onHover({ label, x, y } satisfies HoverTip);
      else if (lastLabel !== null) onHover(null);
      lastLabel = label;
    });
  };
  const onLeave = () => {
    if (hoverFrame) cancelAnimationFrame(hoverFrame);
    hoverFrame = 0;
    if (lastLabel !== null) onHover(null);
    lastLabel = null;
  };
  const onDoubleClick = (ev: MouseEvent) => {
    const ray = panel.rayAt(ev.offsetX, ev.offsetY);
    const hit = ray ? pick(ray, true) : null;
    if (hit) panel.setTarget(hit.point);
  };
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("dblclick", onDoubleClick);

  return {
    sync() {
      syncProxy();
      syncVoxels();
      panel.invalidate();
    },
    zoom: (factor) => panel.zoom(factor),
    resetView: () => panel.resetView(),
    dispose() {
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("dblclick", onDoubleClick);
      if (hoverFrame) cancelAnimationFrame(hoverFrame);
      panel.dispose();
    },
  };
};
