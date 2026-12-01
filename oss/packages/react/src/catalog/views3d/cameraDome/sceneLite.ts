// The view-direction dome on Babylon Lite (WebGPU): the default backend
// (ADR 0056). Loaded only through a dynamic import once `detectRenderBackend()`
// resolves to "lite".
//
// - The reference dome is a wireframe line system of the sphere
//   (`createWireframe`), drawn as latitude and longitude lines without core's
//   triangle diagonals.
// - Markers are picked against their own boxes, since Lite's mesh picker is an
//   async GPU readback.

import {
  addToScene,
  createBox,
  createLines,
  createSphere,
  createSphereData,
  createStandardMaterial,
  createTexture2DFromPixels,
  flushThinInstances,
  releaseTexture,
  removeFromScene,
  setStandardOpacityTexture,
  setThinInstanceColors,
  setThinInstances,
  vec3,
} from "@babylonjs/lite";
import type { Mesh, Texture2D } from "@babylonjs/lite";

import { CLEAR_RGBA } from "../../lib/panelScene";
import { NearestHit, rayAabb, type PickRay } from "../../lib/rayPick";
import { createLitePanel } from "../../render/litePanel";
import { attachLitePicking } from "../../render/litePicking";
import { createWireframe } from "../../render/liteWireframe";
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
  type DomeMarkers,
} from "./model";
import type { BuildDomeScene } from "./types";

export const buildDomeScene: BuildDomeScene = async (inputs) => {
  const { canvas, inputTarget, data, onHover } = inputs;
  const panel = await createLitePanel({
    canvas,
    inputTarget,
    home: DOME_HOME,
    clearColor: CLEAR_RGBA,
    lightDirection: DOME_LIGHT,
    radiusLimits: DOME_RADIUS_LIMITS,
  });
  const { engine, scene } = panel;

  // Reference dome, horizon ring and forward indicator.
  const dome = createWireframe(
    engine,
    createSphereData({ diameter: DOME_DIAMETER, segments: DOME_SEGMENTS }),
    { name: "dome", color: { r: DOME_RGB[0], g: DOME_RGB[1], b: DOME_RGB[2], a: DOME_ALPHA } },
  );
  addToScene(scene, dome);
  const line = (name: string, points: [number, number, number][], rgb: readonly number[]) => {
    const mesh = createLines(engine, {
      name,
      points: points.map((p) => vec3(p[0], p[1], p[2])),
      color: { r: rgb[0]!, g: rgb[1]!, b: rgb[2]!, a: 1 },
    });
    mesh.pickable = false;
    addToScene(scene, mesh);
  };
  line("dome-horizon", horizonPoints(), HORIZON_RGB);
  line("dome-forward", FORWARD_POINTS, FORWARD_RGB);

  let content: Mesh[] = [];
  let texture: Texture2D | null = null;
  let markers: DomeMarkers | null = null;
  const sync = () => {
    for (const mesh of content) removeFromScene(scene, mesh);
    content = [];
    if (texture) releaseTexture(texture);
    texture = null;
    markers = null;
    const { bins, gridSize, mode } = data();
    if (bins.length === 0) return;

    if (mode === "markers") {
      markers = domeMarkers(bins, gridSize);
      const box = createBox(engine, 1);
      box.name = "dome-marker";
      box.pickable = false;
      // Unlit: Lite shades emissive × diffuse, tinted by the instance colors.
      const mat = createStandardMaterial();
      mat.disableLighting = true;
      mat.diffuseColor = [1, 1, 1];
      mat.emissiveColor = [1, 1, 1];
      mat.specularColor = [0, 0, 0];
      box.material = mat;
      setThinInstances(box, markers.matrices, markers.count);
      setThinInstanceColors(box, markers.colors);
      flushThinInstances(box);
      addToScene(scene, box);
      content.push(box);
    } else {
      // Skydome: the bins splatted into a continuous equirectangular heat texture
      // wrapped on a globe, its alpha as the opacity.
      const equirect = domeEquirect(bins, gridSize);
      texture = createTexture2DFromPixels(
        engine,
        new Uint8Array(equirect.rgba.buffer, equirect.rgba.byteOffset, equirect.rgba.byteLength),
        equirect.width,
        equirect.height,
        // Smooth like core's texture; wrap around the seam in U.
        { minFilter: "linear", magFilter: "linear", addressModeU: "repeat" },
      );
      const globe = createSphere(engine, { diameter: DOME_DIAMETER, segments: 48 });
      globe.name = "dome-sky";
      globe.pickable = false;
      const mat = createStandardMaterial();
      mat.disableLighting = true;
      mat.diffuseColor = [1, 1, 1];
      mat.emissiveColor = [1, 1, 1];
      mat.specularColor = [0, 0, 0];
      mat.diffuseTexture = texture;
      setStandardOpacityTexture(mat, texture);
      mat.backFaceCulling = false;
      globe.material = mat;
      addToScene(scene, globe);
      content.push(globe);
    }
  };
  sync();

  const pick = (ray: PickRay): NearestHit => {
    const nearest = new NearestHit();
    if (markers) {
      for (let i = 0; i < markers.count; i++) {
        nearest.consider(rayAabb(ray, markers.boxes[i]!), markers.labels[i]!);
      }
    }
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
