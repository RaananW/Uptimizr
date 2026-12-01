// The gaze→mesh flow on Babylon core (WebGL): the fallback backend for browsers
// without a WebGPU adapter. Loaded only through a dynamic import, and only when
// the panel falls back to core (ADR 0056).

import { Color3, Vector3 } from "@babylonjs/core/Maths/math.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";

import { createCorePanel } from "../../render/corePanel";
import { FLOW_LIGHT, SOURCE_DOME_ALPHA, SOURCE_DOME_RGB, SOURCE_DOME_SEGMENTS } from "./model";
import { flowContent, frameFlow } from "./scene";
import type { BuildFlowScene } from "./types";

export const buildFlowScene: BuildFlowScene = async (inputs) => {
  const { canvas, inputTarget, twoStage, gridSize, data, onHover } = inputs;
  // Framed once per build: later data refreshes only repaint the content.
  const framing = frameFlow(twoStage, data());
  const panel = createCorePanel({
    canvas,
    inputTarget,
    home: framing.home,
    name: twoStage ? "ts" : "flow",
    onHover,
    lightDirection: FLOW_LIGHT,
  });
  const { scene } = panel;

  // Faint source dome reference (aggregate mode): static, built once.
  if (framing.aggregate) {
    const { center, sourceRadius } = framing.aggregate;
    const dome = MeshBuilder.CreateSphere(
      "flow-source-dome",
      { diameter: sourceRadius * 2, segments: SOURCE_DOME_SEGMENTS },
      scene,
    );
    dome.position = new Vector3(...center);
    const mat = new StandardMaterial("flow-source-dome-mat", scene);
    mat.wireframe = true;
    mat.disableLighting = true;
    mat.emissiveColor = new Color3(...SOURCE_DOME_RGB);
    mat.alpha = SOURCE_DOME_ALPHA;
    dome.material = mat;
    dome.isPickable = false;
  }

  let content: { dispose: (a?: boolean, b?: boolean) => void }[] = [];
  const sync = () => {
    for (const d of content) d.dispose(false, true);
    content = [];
    const { nodes, tubes, stems } = flowContent(framing, gridSize, data());
    nodes.forEach((n, i) => {
      const sphere = MeshBuilder.CreateSphere(
        `flow-node-${i}`,
        { diameter: n.diameter, segments: n.segments },
        scene,
      );
      sphere.position = new Vector3(...n.pos);
      const mat = new StandardMaterial(`flow-node-mat-${i}`, scene);
      mat.disableLighting = true;
      mat.emissiveColor = new Color3(...n.rgb);
      mat.alpha = n.alpha;
      sphere.material = mat;
      sphere.isPickable = n.label !== null;
      if (n.label !== null) sphere.metadata = { hoverLabel: n.label };
      content.push(sphere);
    });
    tubes.forEach((t, i) => {
      const tube = MeshBuilder.CreateTube(
        `flow-link-${i}`,
        {
          path: t.path.map((p) => new Vector3(...p)),
          radius: t.radius,
          tessellation: 8,
          cap: 0,
          sideOrientation: 0,
        },
        scene,
      );
      const mat = new StandardMaterial(`flow-link-mat-${i}`, scene);
      mat.disableLighting = true;
      mat.emissiveColor = new Color3(...t.rgb);
      mat.alpha = t.alpha;
      tube.material = mat;
      tube.isPickable = true;
      tube.metadata = { hoverLabel: t.label };
      content.push(tube);
    });
    stems.forEach((s, i) => {
      const stem = MeshBuilder.CreateLines(
        `flow-stem-${i}`,
        { points: [new Vector3(...s.from), new Vector3(...s.to)] },
        scene,
      );
      stem.color = new Color3(...s.rgb);
      stem.isPickable = false;
      content.push(stem);
    });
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
