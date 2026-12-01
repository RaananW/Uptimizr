// Click rays on Babylon core (WebGL): the fallback backend for browsers without a
// WebGPU adapter. Loaded only through a dynamic import, and only when the panel
// falls back to core (ADR 0056).

import { Color3, Color4, Matrix, Vector3 } from "@babylonjs/core/Maths/math.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";

import { HOME_ALPHA, HOME_BETA } from "../../lib/panelScene";
import { createCorePanel } from "../../render/corePanel";
import { createCoreProxyBackdrop } from "../../render/coreProxyBackdrop";
import {
  ALL,
  EYE_RGB,
  eyeCenters,
  eyeDiameter,
  frameRays,
  gateRays,
  HUB_RGB,
  hubDiameter,
  meshRose,
  rayLines,
  roseRadius,
  type ColoredSegments,
} from "./model";
import type { BuildClickRaysScene } from "./types";

/** A vertex-colored line system from model segments (none when empty). */
function lineSystem(name: string, segments: ColoredSegments, scene: Scene): Mesh | null {
  if (segments.count === 0) return null;
  const { points: p, colors: c } = segments;
  const lines: Vector3[][] = [];
  const colors: Color4[][] = [];
  for (let i = 0; i < segments.count; i++) {
    const o = i * 6;
    const k = i * 8;
    lines.push([new Vector3(p[o], p[o + 1], p[o + 2]), new Vector3(p[o + 3], p[o + 4], p[o + 5])]);
    colors.push([
      new Color4(c[k], c[k + 1], c[k + 2], c[k + 3]),
      new Color4(c[k + 4], c[k + 5], c[k + 6], c[k + 7]),
    ]);
  }
  const mesh = MeshBuilder.CreateLineSystem(name, { lines, colors, useVertexAlpha: true }, scene);
  mesh.isPickable = false;
  return mesh;
}

/** An unlit sphere material in `rgb`. */
function unlit(name: string, rgb: readonly [number, number, number], scene: Scene) {
  const mat = new StandardMaterial(name, scene);
  mat.disableLighting = true;
  mat.emissiveColor = new Color3(...rgb);
  return mat;
}

export const buildClickRaysScene: BuildClickRaysScene = async (inputs) => {
  const { canvas, inputTarget, cellSize, data, onHover } = inputs;
  // Frame once from every ray present at build time. Gate changes only repaint
  // the content and never reset the user's orbit camera.
  const framing = frameRays(data().rays, cellSize);
  const home = {
    target: framing.center,
    alpha: HOME_ALPHA,
    beta: HOME_BETA,
    radius: framing.radius * 2.4,
  };
  const panel = createCorePanel({ canvas, inputTarget, home, name: "rays", onHover });
  const { scene } = panel;
  const backdrop = createCoreProxyBackdrop(scene);
  const reach = roseRadius(cellSize, framing.radius);

  let content: Mesh[] = [];
  const sync = () => {
    const { rays, proxyMeshes, focusKey, meshFocus } = data();
    backdrop.sync(proxyMeshes);
    for (const mesh of content) mesh.dispose(false, true);
    content = [];

    const visible = gateRays(rays, focusKey);
    const lines = lineSystem("click-rays", rayLines(visible), scene);
    if (lines) content.push(lines);

    // Viewpoint markers: a small "eye" sphere at each visible camera voxel.
    const eyes = eyeCenters(visible, cellSize);
    if (eyes.length > 0) {
      const eye = MeshBuilder.CreateSphere(
        "rays-eye",
        { diameter: eyeDiameter(cellSize), segments: 6 },
        scene,
      );
      eye.material = unlit("rays-eye-mat", EYE_RGB, scene);
      const matrices = new Float32Array(eyes.length * 16);
      eyes.forEach((c, i) => Matrix.Translation(...c).copyToArray(matrices, i * 16));
      eye.thinInstanceSetBuffer("matrix", matrices, 16, true);
      content.push(eye);
    }

    // Per-mesh incoming-direction rose (§7.3).
    if (meshFocus !== ALL) {
      const rose = meshRose(rays, meshFocus, proxyMeshes, reach);
      if (rose) {
        const spokes = lineSystem("mesh-rose", rose.spokes, scene);
        if (spokes) content.push(spokes);
        const hub = MeshBuilder.CreateSphere(
          "mesh-rose-hub",
          { diameter: hubDiameter(cellSize), segments: 8 },
          scene,
        );
        hub.material = unlit("mesh-rose-hub-mat", HUB_RGB, scene);
        hub.position = new Vector3(...rose.centroid);
        hub.isPickable = true;
        hub.metadata = { hoverLabel: meshFocus };
        content.push(hub);
      }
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
