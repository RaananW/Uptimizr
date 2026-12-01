// Click rays on Babylon Lite (WebGPU): the default backend (ADR 0056). Loaded
// only through a dynamic import once `detectRenderBackend()` resolves to "lite".
//
// Hover and double-click focus pick against the panel's own data (proxy AABBs,
// the rose hub, the eye markers) instead of through the engine, since Lite's mesh
// picker is an async GPU readback.

import { removeFromScene } from "@babylonjs/lite";
import type { Mesh } from "@babylonjs/lite";

import {
  HOME_ALPHA,
  HOME_BETA,
  CLEAR_RGBA,
  writeTranslation,
  type Vec3Tuple,
} from "../../lib/panelScene";
import { NearestHit, pickProxies, raySphere, type PickRay } from "../../lib/rayPick";
import { createLitePanel } from "../../render/litePanel";
import { attachLitePicking } from "../../render/litePicking";
import { createLiteProxyBackdrop } from "../../render/liteProxyBackdrop";
import { addSegments, addUnlitSphere, setInstances } from "../../render/liteShapes";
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
} from "./model";
import type { BuildClickRaysScene } from "./types";

export const buildClickRaysScene: BuildClickRaysScene = async (inputs) => {
  const { canvas, inputTarget, cellSize, data, onHover } = inputs;
  const framing = frameRays(data().rays, cellSize);
  const home = {
    target: framing.center,
    alpha: HOME_ALPHA,
    beta: HOME_BETA,
    radius: framing.radius * 2.4,
  };
  const panel = await createLitePanel({ canvas, inputTarget, home, clearColor: CLEAR_RGBA });
  const { engine, scene } = panel;
  const backdrop = createLiteProxyBackdrop(panel);
  const reach = roseRadius(cellSize, framing.radius);

  let content: Mesh[] = [];
  // What is drawn now, for picking.
  let eyes: Vec3Tuple[] = [];
  let hub: { center: Vec3Tuple; label: string } | null = null;

  const sync = () => {
    const { rays, proxyMeshes, focusKey, meshFocus } = data();
    backdrop.sync(proxyMeshes);
    for (const mesh of content) removeFromScene(scene, mesh);
    content = [];
    hub = null;

    const visible = gateRays(rays, focusKey);
    const lines = addSegments(engine, scene, "click-rays", rayLines(visible));
    if (lines) content.push(lines);

    eyes = eyeCenters(visible, cellSize);
    if (eyes.length > 0) {
      const eye = addUnlitSphere(engine, scene, "rays-eye", eyeDiameter(cellSize), EYE_RGB);
      const matrices = new Float32Array(eyes.length * 16);
      eyes.forEach((c, i) => writeTranslation(matrices, i, c[0], c[1], c[2]));
      setInstances(eye, matrices, eyes.length);
      content.push(eye);
    }

    if (meshFocus !== ALL) {
      const rose = meshRose(rays, meshFocus, proxyMeshes, reach);
      if (rose) {
        const spokes = addSegments(engine, scene, "mesh-rose", rose.spokes);
        if (spokes) content.push(spokes);
        const sphere = addUnlitSphere(
          engine,
          scene,
          "mesh-rose-hub",
          hubDiameter(cellSize),
          HUB_RGB,
          8,
        );
        sphere.position.x = rose.centroid[0];
        sphere.position.y = rose.centroid[1];
        sphere.position.z = rose.centroid[2];
        content.push(sphere);
        hub = { center: rose.centroid, label: meshFocus };
      }
    }
  };
  sync();

  /** Proxies and the rose hub carry labels; eyes only occlude (and focus). */
  const pick = (ray: PickRay): NearestHit => {
    const nearest = new NearestHit();
    pickProxies(ray, data().proxyMeshes, nearest);
    const eyeRadius = eyeDiameter(cellSize) / 2;
    for (const c of eyes) nearest.consider(raySphere(ray, c[0], c[1], c[2], eyeRadius), null);
    if (hub) {
      const [x, y, z] = hub.center;
      nearest.consider(raySphere(ray, x, y, z, hubDiameter(cellSize) / 2), hub.label);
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
