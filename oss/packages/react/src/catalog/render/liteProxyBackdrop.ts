// The scene-proxy backdrop on Babylon Lite: one thin-instanced wireframe unit box
// per proxy mesh AABB (ADR 0014), at the core backend's translucent wireframe
// color. It rebuilds only when the proxy geometry changes, so a live data refresh
// doesn't churn it.

import {
  addToScene,
  createBoxData,
  flushThinInstances,
  removeFromScene,
  setMeshVisible,
  setThinInstances,
} from "@babylonjs/lite";
import type { Mesh } from "@babylonjs/lite";

import type { SceneProxyMesh } from "../../api";
import { buildProxyMatrices, PROXY_ALPHA, PROXY_RGB, proxySignature } from "../lib/panelScene";
import type { LitePanel } from "./litePanel";
import { createWireframe } from "./liteWireframe";

const PROXY_LINE_COLOR = { r: PROXY_RGB[0], g: PROXY_RGB[1], b: PROXY_RGB[2], a: PROXY_ALPHA };

/** A proxy backdrop that follows the panel's latest proxy meshes. */
export interface LiteProxyBackdrop {
  /** Rebuild if `proxies` differ from what is drawn. */
  sync(proxies: readonly SceneProxyMesh[]): void;
  /** Show or hide the boxes (kept across rebuilds). */
  setVisible(visible: boolean): void;
}

/** Create an (initially empty) proxy backdrop in `panel`'s scene. */
export function createLiteProxyBackdrop(panel: LitePanel): LiteProxyBackdrop {
  let lines: Mesh | null = null;
  let signature = "\u0000";
  let visible = true;
  return {
    setVisible(next) {
      visible = next;
      if (lines) setMeshVisible(lines, visible);
    },
    sync(proxies) {
      const sig = proxySignature(proxies);
      if (sig === signature) return;
      signature = sig;
      if (lines) {
        removeFromScene(panel.scene, lines);
        lines = null;
      }
      if (proxies.length === 0) return;
      lines = createWireframe(panel.engine, createBoxData(1), {
        name: "scene-proxy",
        color: PROXY_LINE_COLOR,
        useThinInstances: true,
      });
      setThinInstances(lines, buildProxyMatrices(proxies), proxies.length);
      flushThinInstances(lines);
      addToScene(panel.scene, lines);
      if (!visible) setMeshVisible(lines, false);
    },
  };
}
