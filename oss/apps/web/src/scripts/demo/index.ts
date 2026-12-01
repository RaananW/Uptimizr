// The tabbed hero demo. Each tab reproduces a real dashboard 3D panel (View dome,
// Click rays, Flow Sankey, World heatmap) with emulated data, in the dashboard's
// colors.
//
// It renders on Babylon Lite (WebGPU) when the browser has a WebGPU adapter, and
// on Babylon core (WebGL) otherwise, as the dashboard panels do (ADR 0056). Each
// engine is its own dynamically imported chunk, loaded only once the hero is in
// view, so neither is on the critical path and a WebGPU browser never downloads
// the fallback.

import { TAB_META } from "./layout.js";
import type { BuildDemoScene, DemoScene } from "./types.js";

export interface DemoElements {
  canvas: HTMLCanvasElement;
  tabButtons: HTMLButtonElement[];
  badge: HTMLElement;
  hint: HTMLElement;
}

export interface DemoHandle {
  dispose(): void;
}

type Backend = "lite" | "core";

declare global {
  /** Force a backend before the demo starts (tests): `"lite"` or `"core"`. */
  var __UPTIMIZR_RENDERER__: Backend | undefined;
}

/** Lite when a WebGPU adapter is available, core otherwise. */
async function detectBackend(): Promise<Backend> {
  const forced = globalThis.__UPTIMIZR_RENDERER__;
  if (forced === "lite" || forced === "core") return forced;
  const gpu = (navigator as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return "core";
  try {
    return (await gpu.requestAdapter()) ? "lite" : "core";
  } catch {
    return "core";
  }
}

async function loadBackend(backend: Backend): Promise<BuildDemoScene> {
  return backend === "lite"
    ? (await import("./sceneLite.js")).buildDemoScene
    : (await import("./sceneCore.js")).buildDemoScene;
}

/**
 * Swap `canvas` for a fresh copy. A canvas that held a WebGPU context can never
 * get a WebGL one, so the core fallback needs a new element.
 */
function freshCanvas(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const next = canvas.cloneNode(false) as HTMLCanvasElement;
  canvas.replaceWith(next);
  return next;
}

/** Boot the tabbed hero demo. */
export function initSceneDemo(elements: DemoElements): DemoHandle {
  const { tabButtons, badge, hint } = elements;
  let canvas = elements.canvas;
  const reduced =
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let scene: DemoScene | null = null;
  let disposed = false;
  let activeIndex = 0;

  const applyTab = (index: number): void => {
    activeIndex = index;
    const meta = TAB_META[index];
    if (meta) {
      badge.textContent = meta.badge;
      hint.textContent = meta.hint;
    }
    tabButtons.forEach((btn, i) => {
      const selected = i === index;
      btn.setAttribute("aria-selected", String(selected));
      btn.tabIndex = selected ? 0 : -1;
    });
    scene?.show(index);
  };

  const select = (index: number): void => {
    if (index !== activeIndex) applyTab(index);
    tabButtons[index]?.focus();
  };

  tabButtons.forEach((btn, i) => {
    btn.addEventListener("click", () => select(i));
    btn.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        event.preventDefault();
        select((i + 1) % TAB_META.length);
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        event.preventDefault();
        select((i - 1 + TAB_META.length) % TAB_META.length);
      }
    });
  });
  applyTab(0);

  void (async () => {
    const backend = await detectBackend();
    let built: DemoScene;
    let drawnBy = backend;
    try {
      built = await (await loadBackend(backend))(canvas, { reduced });
    } catch (err) {
      if (backend !== "lite" || disposed) throw err;
      console.warn("[uptimizr] Babylon Lite failed to start; using the WebGL fallback.", err);
      canvas = freshCanvas(canvas);
      drawnBy = "core";
      built = await (await loadBackend("core"))(canvas, { reduced });
    }
    if (disposed) {
      built.dispose();
      return;
    }
    scene = built;
    // Babylon core sets the canvas tabindex to 1; keep it at 0 so the canvas stays
    // keyboard-focusable for the camera controls without tripping the Lighthouse
    // "tabindex > 0" audit.
    canvas.tabIndex = 0;
    canvas.dataset.renderer = drawnBy;
    scene.show(activeIndex);
  })();

  return {
    dispose() {
      disposed = true;
      scene?.dispose();
      scene = null;
    },
  };
}
