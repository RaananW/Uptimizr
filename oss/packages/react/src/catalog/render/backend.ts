// Which engine renders the 3D panels.
//
// Babylon Lite is the default panel renderer: it is several times smaller and
// faster to load than Babylon core. Lite only runs on WebGPU, so a browser
// without a WebGPU adapter (some Firefox and Safari versions, many VMs, headless
// CI) falls back to Babylon core over WebGL.
//
// The choice is made when a 3D panel mounts, never at import time, and each
// backend lives in its own dynamically imported module. So neither engine is in
// the initial bundle, and the core fallback is only downloaded by a browser that
// needs it.
//
// This module imports no engine code.

/** A 3D panel render backend. */
export type RenderBackend = "lite" | "core";

/**
 * Global override, mainly for tests: set `globalThis.__UPTIMIZR_RENDERER__` to
 * `"lite"` or `"core"` before a panel mounts to force that backend.
 */
declare global {
  var __UPTIMIZR_RENDERER__: RenderBackend | undefined;
}

/** The slice of `navigator.gpu` this reads (kept structural: no WebGPU typings needed). */
interface GpuLike {
  requestAdapter(): Promise<unknown>;
}

let detected: Promise<RenderBackend> | null = null;

async function probe(): Promise<RenderBackend> {
  const gpu = (globalThis.navigator as { gpu?: GpuLike } | undefined)?.gpu;
  if (!gpu) return "core";
  try {
    return (await gpu.requestAdapter()) ? "lite" : "core";
  } catch {
    return "core";
  }
}

/**
 * Resolve the backend for this browser: Lite when a WebGPU adapter is
 * available, core otherwise. The adapter probe runs once per page.
 */
export function detectRenderBackend(): Promise<RenderBackend> {
  const forced = globalThis.__UPTIMIZR_RENDERER__;
  if (forced === "lite" || forced === "core") return Promise.resolve(forced);
  detected ??= probe();
  return detected;
}

/** Forget the cached probe (tests only). */
export function resetRenderBackendForTests(): void {
  detected = null;
}
