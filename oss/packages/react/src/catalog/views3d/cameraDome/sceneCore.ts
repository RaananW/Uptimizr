// The view-direction dome on Babylon core (WebGL): the fallback backend for
// browsers without a WebGPU adapter. Loaded only through a dynamic import, and
// only when the panel falls back to core (ADR 0056).

import { Color3, Vector3 } from "@babylonjs/core/Maths/math.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture.js";

import { createCorePanel } from "../../render/corePanel";
import {
  DOME_ALPHA,
  DOME_DIAMETER,
  DOME_HOME,
  DOME_LIGHT,
  DOME_RADIUS_LIMITS,
  DOME_RGB,
  DOME_SEGMENTS,
  domeEquirect,
  domeMarkers,
  FORWARD_POINTS,
  FORWARD_RGB,
  HORIZON_RGB,
  horizonPoints,
} from "./model";
import type { BuildDomeScene } from "./types";

export const buildDomeScene: BuildDomeScene = async (inputs) => {
  const { canvas, inputTarget, data, onHover } = inputs;
  const panel = createCorePanel({
    canvas,
    inputTarget,
    home: DOME_HOME,
    name: "dome",
    onHover,
    lightDirection: DOME_LIGHT,
    radiusLimits: DOME_RADIUS_LIMITS,
  });
  const { scene } = panel;

  // Reference dome (faint wireframe) so directions read as "on a sphere".
  const dome = MeshBuilder.CreateSphere(
    "dome",
    { diameter: DOME_DIAMETER, segments: DOME_SEGMENTS },
    scene,
  );
  const domeMat = new StandardMaterial("dome-mat", scene);
  domeMat.wireframe = true;
  domeMat.disableLighting = true;
  domeMat.emissiveColor = new Color3(...DOME_RGB);
  domeMat.alpha = DOME_ALPHA;
  dome.material = domeMat;
  dome.isPickable = false;

  const horizon = MeshBuilder.CreateLines(
    "dome-horizon",
    { points: horizonPoints().map((p) => new Vector3(...p)) },
    scene,
  );
  horizon.color = new Color3(...HORIZON_RGB);
  horizon.isPickable = false;
  const forward = MeshBuilder.CreateLines(
    "dome-forward",
    { points: FORWARD_POINTS.map((p) => new Vector3(...p)) },
    scene,
  );
  forward.color = new Color3(...FORWARD_RGB);
  forward.isPickable = false;

  let content: Mesh[] = [];
  const sync = () => {
    for (const mesh of content) mesh.dispose(false, true);
    content = [];
    const { bins, gridSize, mode } = data();
    if (bins.length === 0) return;

    if (mode === "markers") {
      const markers = domeMarkers(bins, gridSize);
      const box = MeshBuilder.CreateBox("dome-marker", { size: 1 }, scene);
      const mat = new StandardMaterial("dome-marker-mat", scene);
      mat.disableLighting = true;
      mat.emissiveColor = Color3.White();
      mat.specularColor = new Color3(0, 0, 0);
      box.material = mat;
      box.isPickable = true;
      box.thinInstanceEnablePicking = true;
      box.thinInstanceSetBuffer("matrix", markers.matrices, 16, true);
      box.thinInstanceSetBuffer("color", markers.colors, 4, true);
      box.metadata = { hoverLabels: markers.labels };
      content.push(box);
    } else {
      // Skydome: the bins splatted into a continuous equirectangular heat texture
      // wrapped on a globe. Orbit from outside; the §7.6 dev overlay
      // (`showGazeSkydome`) is the inward, stand-inside form for WebXR.
      const equirect = domeEquirect(bins, gridSize);
      const tex = new DynamicTexture(
        "dome-skytex",
        { width: equirect.width, height: equirect.height },
        scene,
        false,
      );
      tex.hasAlpha = true;
      const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
      const image = ctx.createImageData(equirect.width, equirect.height);
      image.data.set(equirect.rgba);
      ctx.putImageData(image, 0, 0);
      // Row 0 of the equirect is the top (elevation +90°): upload it unflipped.
      tex.update(false);

      const globe = MeshBuilder.CreateSphere(
        "dome-sky",
        { diameter: DOME_DIAMETER, segments: 48, sideOrientation: Mesh.DOUBLESIDE },
        scene,
      );
      const skyMat = new StandardMaterial("dome-sky-mat", scene);
      skyMat.disableLighting = true;
      // Core adds emissiveColor to the emissive texture, so it must be black or
      // the heat field washes out to white.
      skyMat.emissiveColor = Color3.Black();
      skyMat.diffuseColor = new Color3(0, 0, 0);
      skyMat.specularColor = new Color3(0, 0, 0);
      skyMat.emissiveTexture = tex;
      skyMat.opacityTexture = tex;
      skyMat.backFaceCulling = false;
      globe.material = skyMat;
      globe.isPickable = false;
      content.push(globe);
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
