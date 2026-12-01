// The scene-proxy backdrop on Babylon core: one thin-instanced wireframe unit box
// per proxy mesh AABB (ADR 0014), each instance pickable and labelled with its
// mesh name (#123). It rebuilds only when the proxy geometry changes. The Lite
// counterpart is `./liteProxyBackdrop`.

import { Color3 } from "@babylonjs/core/Maths/math.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
// Side-effect: augments Mesh.prototype with thinInstance* methods.
import "@babylonjs/core/Meshes/thinInstanceMesh.js";

import type { SceneProxyMesh } from "../../api";
import { buildProxyMatrices, PROXY_ALPHA, PROXY_RGB, proxySignature } from "../lib/panelScene";

/** A proxy backdrop that follows the panel's latest proxy meshes. */
export interface CoreProxyBackdrop {
  /** Rebuild if `proxies` differ from what is drawn. */
  sync(proxies: readonly SceneProxyMesh[]): void;
  /** Show or hide the boxes (kept across rebuilds). */
  setVisible(visible: boolean): void;
}

/** Create an (initially empty) proxy backdrop in `scene`. */
export function createCoreProxyBackdrop(scene: Scene): CoreProxyBackdrop {
  let box: Mesh | null = null;
  let signature = "\u0000";
  let visible = true;
  return {
    setVisible(next) {
      visible = next;
      box?.setEnabled(visible);
    },
    sync(proxies) {
      const sig = proxySignature(proxies);
      if (sig === signature) return;
      signature = sig;
      if (box) {
        box.dispose(false, true);
        box = null;
      }
      if (proxies.length === 0) return;
      box = MeshBuilder.CreateBox("scene-proxy", { size: 1 }, scene);
      const mat = new StandardMaterial("scene-proxy-mat", scene);
      mat.wireframe = true;
      mat.disableLighting = true;
      mat.emissiveColor = new Color3(...PROXY_RGB);
      mat.alpha = PROXY_ALPHA;
      box.material = mat;
      box.isPickable = true;
      box.thinInstanceEnablePicking = true;
      // Per-instance hover labels so hovering a proxy box names the mesh (#123).
      box.metadata = { hoverLabels: proxies.map((m) => m.name) };
      box.thinInstanceSetBuffer("matrix", buildProxyMatrices(proxies), 16, true);
      box.setEnabled(visible);
    },
  };
}
