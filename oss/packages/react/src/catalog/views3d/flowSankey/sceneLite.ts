// The gaze→mesh flow on Babylon Lite (WebGPU): the default backend (ADR 0056).
// Loaded only through a dynamic import once `detectRenderBackend()` resolves to
// "lite".
//
// - The source dome (aggregate mode) is a wireframe line system of the sphere,
//   drawn as latitude and longitude lines without core's triangle diagonals.
// - Hover and double-click focus pick against the drawn nodes and tube curves,
//   since Lite's mesh picker is an async GPU readback.

import {
  addToScene,
  createLines,
  createSphere,
  createSphereData,
  createStandardMaterial,
  createTube,
  removeFromScene,
  vec3,
} from "@babylonjs/lite";
import type { Mesh, StandardMaterialProps } from "@babylonjs/lite";

import { CLEAR_RGBA, type Vec3Tuple } from "../../lib/panelScene";
import { NearestHit, raySegment, raySphere, type PickRay } from "../../lib/rayPick";
import { createLitePanel } from "../../render/litePanel";
import { attachLitePicking } from "../../render/litePicking";
import { createWireframe } from "../../render/liteWireframe";
import {
  FLOW_LIGHT,
  SOURCE_DOME_ALPHA,
  SOURCE_DOME_RGB,
  SOURCE_DOME_SEGMENTS,
  type FlowContent,
} from "./model";
import { flowContent, frameFlow } from "./scene";
import type { BuildFlowScene } from "./types";

/** An unlit material in `rgb` at `alpha` (Lite shades emissive × diffuse when unlit). */
function unlit(rgb: Vec3Tuple, alpha: number): StandardMaterialProps {
  const mat = createStandardMaterial();
  mat.disableLighting = true;
  mat.diffuseColor = [1, 1, 1];
  mat.specularColor = [0, 0, 0];
  mat.emissiveColor = [rgb[0], rgb[1], rgb[2]];
  mat.alpha = alpha;
  return mat;
}

export const buildFlowScene: BuildFlowScene = async (inputs) => {
  const { canvas, inputTarget, twoStage, gridSize, data, onHover } = inputs;
  const framing = frameFlow(twoStage, data());
  const panel = await createLitePanel({
    canvas,
    inputTarget,
    home: framing.home,
    clearColor: CLEAR_RGBA,
    lightDirection: FLOW_LIGHT,
  });
  const { engine, scene } = panel;

  if (framing.aggregate) {
    const { center, sourceRadius } = framing.aggregate;
    const dome = createWireframe(
      engine,
      createSphereData({ diameter: sourceRadius * 2, segments: SOURCE_DOME_SEGMENTS }),
      {
        name: "flow-source-dome",
        color: {
          r: SOURCE_DOME_RGB[0],
          g: SOURCE_DOME_RGB[1],
          b: SOURCE_DOME_RGB[2],
          a: SOURCE_DOME_ALPHA,
        },
      },
    );
    dome.position.x = center[0];
    dome.position.y = center[1];
    dome.position.z = center[2];
    addToScene(scene, dome);
  }

  let meshes: Mesh[] = [];
  let drawn: FlowContent = { nodes: [], tubes: [], stems: [] };
  const sync = () => {
    for (const mesh of meshes) removeFromScene(scene, mesh);
    meshes = [];
    drawn = flowContent(framing, gridSize, data());
    for (const n of drawn.nodes) {
      const sphere = createSphere(engine, { diameter: n.diameter, segments: n.segments });
      sphere.pickable = false;
      sphere.position.x = n.pos[0];
      sphere.position.y = n.pos[1];
      sphere.position.z = n.pos[2];
      sphere.material = unlit(n.rgb, n.alpha);
      addToScene(scene, sphere);
      meshes.push(sphere);
    }
    for (const t of drawn.tubes) {
      const tube = createTube(engine, {
        path: t.path.map((p) => vec3(p[0], p[1], p[2])),
        radius: t.radius,
        tessellation: 8,
        cap: 0,
      });
      tube.pickable = false;
      tube.material = unlit(t.rgb, t.alpha);
      addToScene(scene, tube);
      meshes.push(tube);
    }
    for (const s of drawn.stems) {
      const stem = createLines(engine, {
        points: [vec3(...s.from), vec3(...s.to)],
        color: { r: s.rgb[0], g: s.rgb[1], b: s.rgb[2], a: 1 },
      });
      stem.pickable = false;
      addToScene(scene, stem);
      meshes.push(stem);
    }
  };
  sync();

  /** Labelled nodes and every tube are pickable; tubes get a little slack, being thin. */
  const pick = (ray: PickRay): NearestHit => {
    const nearest = new NearestHit();
    for (const n of drawn.nodes) {
      if (n.label === null) continue;
      nearest.consider(raySphere(ray, n.pos[0], n.pos[1], n.pos[2], n.diameter / 2), n.label);
    }
    for (const t of drawn.tubes) {
      const reach = t.radius * 1.5;
      for (let i = 1; i < t.path.length; i++) {
        nearest.consider(raySegment(ray, t.path[i - 1]!, t.path[i]!, reach), t.label);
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
