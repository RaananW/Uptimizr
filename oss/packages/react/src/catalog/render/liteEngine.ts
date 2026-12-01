// One Babylon Lite engine for every panel on the page.
//
// A Lite engine owns one GPU device, and a device backs only one engine. Giving
// each panel its own engine meant one device per panel: nine on the overview.
// Some adapters refuse that many (Chromium's software adapter on Linux returns no
// adapter after a few), and every device costs GPU memory. So the panels share one
// engine, and each panel's canvas is a surface of it (`createSurface`): device-
// scoped resources (pipelines, buffers, textures) are shared, and a panel renders
// only its own surface (`renderFrame(engine, delta, [surface])`).
//
// The engine's primary surface is a hidden 1×1 offscreen canvas that is never
// rendered, so no panel owns the engine. It is created when the first panel asks
// for a surface and disposed, with its device, when the last one releases it.
//
// Only ever loaded through a backend's dynamic import (see `./backend`).

import { createEngine, createSurface, disposeEngine, disposeSurface } from "@babylonjs/lite";
import type { EngineContext, SurfaceContext } from "@babylonjs/lite";

/** A panel's surface on the shared engine. */
export interface LiteSurfaceLease {
  readonly engine: EngineContext;
  readonly surface: SurfaceContext;
  /** Detach the surface; the last release disposes the engine and its device. */
  release(): void;
}

let shared: Promise<EngineContext> | null = null;
let users = 0;

function hiddenCanvas(): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(1, 1);
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  return canvas;
}

/**
 * Attach `canvas` to the shared engine, creating it if needed. Rejects when
 * WebGPU can't produce a device (the panel then falls back to core).
 */
export async function acquireLiteSurface(canvas: HTMLCanvasElement): Promise<LiteSurfaceLease> {
  users += 1;
  let engine: EngineContext;
  try {
    shared ??= createEngine(hiddenCanvas());
    engine = await shared;
  } catch (err) {
    users -= 1;
    // Let the next panel try again rather than caching the failure.
    shared = null;
    throw err;
  }
  let surface: SurfaceContext;
  try {
    surface = createSurface(engine, canvas);
  } catch (err) {
    releaseEngine();
    throw err;
  }
  let released = false;
  return {
    engine,
    surface,
    release() {
      if (released) return;
      released = true;
      disposeSurface(surface);
      releaseEngine();
    },
  };
}

function releaseEngine(): void {
  users -= 1;
  if (users > 0 || !shared) return;
  const engine = shared;
  shared = null;
  void engine.then(disposeEngine, () => {});
}
