// Gaze-vs-click divergence on Babylon core (WebGL): the fallback backend for
// browsers without a WebGPU adapter. Loaded only through a dynamic import, and
// only when the panel falls back to core (ADR 0056).

import { Color3 } from "@babylonjs/core/Maths/math.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";

import { HOME_ALPHA, HOME_BETA } from "../../lib/panelScene";
import { createCorePanel } from "../../render/corePanel";
import { createCoreProxyBackdrop } from "../../render/coreProxyBackdrop";
import { divergenceLayers, frameDivergence, markerBaseSize, markerFitScale } from "./model";
import type { BuildDivergenceScene } from "./types";

export const buildDivergenceScene: BuildDivergenceScene = async (inputs) => {
  const { canvas, inputTarget, cellSize, data, onHover } = inputs;
  // Frame once per scene build, so data and mode changes never reset the camera.
  const d0 = data();
  const framing = frameDivergence(d0.gazeVoxels, d0.clickVoxels, d0.proxyMeshes, cellSize);
  const home = {
    target: framing.center,
    alpha: HOME_ALPHA,
    beta: HOME_BETA,
    radius: framing.radius * 2.4,
  };
  const panel = createCorePanel({ canvas, inputTarget, home, name: "divergence", onHover });
  const { scene } = panel;
  const backdrop = createCoreProxyBackdrop(scene);
  const fitScale = markerFitScale(framing.radius, cellSize);

  let layerMeshes: Mesh[] = [];
  const sync = () => {
    const { gazeVoxels, clickVoxels, proxyMeshes, mode } = data();
    backdrop.sync(proxyMeshes);
    for (const mesh of layerMeshes) mesh.dispose(false, true);
    layerMeshes = [];
    for (const layer of divergenceLayers(mode, gazeVoxels, clickVoxels, cellSize, fitScale)) {
      const marker = MeshBuilder.CreateSphere(
        layer.name,
        { diameter: markerBaseSize(cellSize), segments: 6 },
        scene,
      );
      const mat = new StandardMaterial(`${layer.name}-mat`, scene);
      mat.diffuseColor = new Color3(1, 1, 1);
      mat.specularColor = new Color3(0, 0, 0);
      // Keep lighting ON: the per-instance `color` buffer modulates the diffuse
      // term, so disabling lighting would drop the voxel colors.
      marker.material = mat;
      marker.metadata = { hoverLabel: layer.label };
      marker.thinInstanceSetBuffer("matrix", layer.matrices, 16, false);
      marker.thinInstanceSetBuffer("color", layer.colors, 4, true);
      layerMeshes.push(marker);
    }
  };
  sync();

  return {
    sync() {
      sync();
      panel.invalidate();
    },
    zoom: (factor) => panel.zoom(factor),
    resetView: () => panel.resetView(),
    dispose: () => panel.dispose(),
  };
};
