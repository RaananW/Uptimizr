// Gaze-vs-click divergence on Babylon Lite (WebGPU): the default backend
// (ADR 0056). Loaded only through a dynamic import once `detectRenderBackend()`
// resolves to "lite". Picking runs against the layers' own marker spheres and the
// proxy AABBs, since Lite's mesh picker is an async GPU readback.

import {
  addToScene,
  createSphere,
  createStandardMaterial,
  flushThinInstances,
  removeFromScene,
  setThinInstanceColors,
  setThinInstances,
} from "@babylonjs/lite";
import type { Mesh } from "@babylonjs/lite";

import { CLEAR_RGBA, HOME_ALPHA, HOME_BETA } from "../../lib/panelScene";
import { NearestHit, pickProxies, raySphere, type PickRay } from "../../lib/rayPick";
import { createLitePanel } from "../../render/litePanel";
import { attachLitePicking } from "../../render/litePicking";
import { createLiteProxyBackdrop } from "../../render/liteProxyBackdrop";
import {
  divergenceLayers,
  frameDivergence,
  markerBaseSize,
  markerFitScale,
  type MarkerLayer,
} from "./model";
import type { BuildDivergenceScene } from "./types";

export const buildDivergenceScene: BuildDivergenceScene = async (inputs) => {
  const { canvas, inputTarget, cellSize, data, onHover } = inputs;
  const d0 = data();
  const framing = frameDivergence(d0.gazeVoxels, d0.clickVoxels, d0.proxyMeshes, cellSize);
  const home = {
    target: framing.center,
    alpha: HOME_ALPHA,
    beta: HOME_BETA,
    radius: framing.radius * 2.4,
  };
  const panel = await createLitePanel({ canvas, inputTarget, home, clearColor: CLEAR_RGBA });
  const { engine, scene } = panel;
  const backdrop = createLiteProxyBackdrop(panel);
  const fitScale = markerFitScale(framing.radius, cellSize);

  let meshes: Mesh[] = [];
  let layers: MarkerLayer[] = [];
  const sync = () => {
    const { gazeVoxels, clickVoxels, proxyMeshes, mode } = data();
    backdrop.sync(proxyMeshes);
    for (const mesh of meshes) removeFromScene(scene, mesh);
    meshes = [];
    layers = divergenceLayers(mode, gazeVoxels, clickVoxels, cellSize, fitScale);
    for (const layer of layers) {
      const marker = createSphere(engine, { diameter: markerBaseSize(cellSize), segments: 6 });
      marker.name = layer.name;
      marker.pickable = false;
      // Lit white base: the per-instance colors tint the diffuse term, as on core.
      const mat = createStandardMaterial();
      mat.diffuseColor = [1, 1, 1];
      mat.specularColor = [0, 0, 0];
      marker.material = mat;
      // Matrices first: they set the instance count the colors are sized against.
      setThinInstances(marker, layer.matrices, layer.count);
      setThinInstanceColors(marker, layer.colors);
      flushThinInstances(marker);
      addToScene(scene, marker);
      meshes.push(marker);
    }
  };
  sync();

  const pick = (ray: PickRay): NearestHit => {
    const nearest = new NearestHit();
    for (const layer of layers) {
      const { centers, radii, count, label } = layer;
      for (let i = 0; i < count; i++) {
        nearest.consider(
          raySphere(ray, centers[i * 3]!, centers[i * 3 + 1]!, centers[i * 3 + 2]!, radii[i]!),
          label,
        );
      }
    }
    pickProxies(ray, data().proxyMeshes, nearest);
    return nearest;
  };
  const detachPicking = attachLitePicking(panel, canvas, { hover: pick, focus: pick, onHover });

  return {
    sync() {
      sync();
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
