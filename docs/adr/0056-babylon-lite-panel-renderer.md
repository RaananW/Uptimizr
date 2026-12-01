# ADR 0056: Babylon Lite renders the 3D panels, with a lazy Babylon core fallback

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Project owner, engineering

## Context

The dashboard's 3D panels (the views in `@uptimizr/react` under `catalog/views3d`) and the
marketing site's interactive demos (`oss/apps/web/src/scripts/demo`) render with
`@babylonjs/core`. Each 3D panel is a code-split chunk, but the core engine inside it is about
270 KB gzipped. Each panel also holds its own WebGL context. Chromium allows about 16 per page,
which is why every panel releases its context on unmount.

`@babylonjs/lite` is Babylon's functional, tree-shakeable engine. The repo already uses it in
`@uptimizr/babylon-lite` and in the Lite drivers of `@uptimizr/heatmap` and `@uptimizr/replay`.
It runs only on WebGPU. Most current desktop and Android browsers have WebGPU, but some browser
versions, many virtual machines and headless CI runners don't expose an adapter.

A spike ported the world heatmap view to Lite. That view backs five catalog panels: the pointer,
gaze, performance, error and guardian boundary heatmaps. Measured on the same panel and data:

|                                               | Babylon Lite | Babylon core |
| --------------------------------------------- | ------------ | ------------ |
| Panel render chunk (gzip)                     | 21 KB        | 274 KB       |
| Test page JS (gzip, incl. ~73 KB React)       | 111 KB       | 397 KB       |
| Time to first render (headless, software GPU) | ~130–160 ms  | ~190–390 ms  |

On a real GPU the two backends look the same. Every interaction works on both: orbit, zoom
buttons, recenter, double-click focus, hover labels, and wheel passthrough so the page scrolls.

## Decision

1. **Babylon Lite is the default renderer** for the `@uptimizr/react` 3D panels and the marketing
   site demos. New 3D panel code targets Lite.

2. **Babylon core remains only as a lazy fallback.** A panel picks its backend when it mounts, never
   at import time. It probes `navigator.gpu.requestAdapter()` once per page: with an adapter it
   loads the Lite module, without one the core module. Each backend is its own dynamically imported
   chunk, so neither engine is in the initial bundle, and a browser with WebGPU never downloads
   core. If Lite fails to start, the panel logs a warning and rebuilds with core on a fresh
   `<canvas>`, because a canvas that has held a WebGPU context can't get a WebGL one.

3. **Each ported panel is split into three modules behind a type-only contract.**
   - `model.ts` is engine-free: framing, instance buffers and colors. Both backends share it, so
     they can't drift apart.
   - `sceneLite.ts` draws the panel on Lite.
   - `sceneCore.ts` draws it on core.

   Two shared pieces serve all Lite panels:
   - `render/litePanel.ts` is the Lite host: render-on-demand, wheel passthrough, zoom and focus.
   - `lib/rayPick.ts` picks against the panel's own data, because Lite's mesh picker is an
     asynchronous GPU readback.

4. **Wireframes are line systems.** Lite has no wireframe material. A Lite panel builds a line
   system from the geometry's triangle edges (`lib/wireframe.ts`, `render/liteWireframe.ts`). This
   is the same line-list technique core's own WebGPU engine uses for `material.wireframe`, since
   WebGPU has no line polygon mode. By default the diagonal between two coplanar triangles is
   dropped, so a box shows its 12 edges and a UV sphere its latitude and longitude lines. Core's
   exact triangle wireframe is available as an option.

5. **One engine per canvas at a time.** Two engines on one canvas share its GPU context, so
   disposing the stale one kills the live one. React StrictMode's mount, unmount and remount in
   development does exactly that. A panel chains its builds: each build waits until the previous
   one has finished and been disposed, and bails before creating an engine if it was superseded.

6. **Scope.** This covers the panels and site demos only. The engine connectors and replay or
   heatmap drivers keep following the customer's engine: `@uptimizr/babylon` and the core drivers
   stay on core.

7. **Order.**
   1. The world heatmap view (the first change).
   2. ClickRays3D.
   3. GazeClickDivergence3D.
   4. CameraDome3D.
   5. FlowSankey3D.
   6. SessionReplay, which needs a Lite scene-backdrop loader in `@uptimizr/replay`.
   7. The marketing site demos.

8. **The core fallback goes in a future major.** It is removed once WebGPU coverage makes it
   unnecessary, in a release that announces it. Until then `@babylonjs/lite` and `@babylonjs/core`
   are both optional peers of `@uptimizr/react`. The Lite peer floor is the version the panels are
   tested against, because Lite ships breaking changes in minor releases.

9. **Testing.**
   - The Playwright project `chromium-webgpu` launches Chromium with
     `--enable-unsafe-webgpu --use-angle=swiftshader`, which exposes a software WebGPU adapter on
     Windows and Linux. It runs the Lite specs.
   - The default project has no adapter, so every other 3D spec exercises the core fallback.
   - Headless Chromium on Linux exposes the adapter but never composites a WebGPU canvas:
     screenshots and canvas readbacks there come out blank, even for a raw WebGPU clear. So the
     specs assert which backend drew a panel (the canvas's `data-renderer`) and its behavior, not
     pixels. Visual parity is checked by hand on a real GPU.

10. **Escape hatch.** Setting `globalThis.__UPTIMIZR_RENDERER__` to `"core"` or `"lite"` before the
    first panel mounts forces that backend.

## Consequences

### Positive

- Each ported panel's render chunk is roughly 13 times smaller, and the panel reaches its first
  frame sooner.
- Panels on WebGPU don't count toward the per-page WebGL context limit, which matters on the
  overview where many 3D panels mount at once.
- Lite's `createEngine` accepts an existing `GPUDevice`, so panels could later share one device
  instead of one each.
- The panels track the direction of Babylon itself, as the connectors already do.

### Negative / trade-offs

- Until the fallback is removed, every ported panel has two backends to maintain, and changes must
  land in both. The shared `model.ts` keeps the geometry, colors and framing in one place, but the
  engine calls are written twice.
- Lite is younger than core. Its API changes in minor releases, so a Lite upgrade needs the panels
  re-tested, and the peer floor rises with it.
- CI can't catch a Lite visual regression on Linux, only a broken backend or behavior. Pixel checks
  stay manual until CI has a runner that composites WebGPU.
- A browser that reports a WebGPU adapter but can't present a WebGPU canvas would show a blank
  panel instead of falling back. This is a browser bug, not seen outside headless test runners;
  the escape hatch covers it, and a presentation check can be added if it shows up in the wild.

## Alternatives considered

- **Stay on Babylon core.** It keeps one backend and works everywhere, but every panel keeps a
  270 KB engine chunk and a WebGL context. Shaking core's imports further doesn't close a gap this
  size.
- **Lite only, with no fallback.** This is the smallest option, but browsers without WebGPU would
  show empty panels. That fails the dashboard's job of showing the data to whoever opens it.
- **`@babylonjs/lite-gl` as the fallback.** It is the WebGL2 counterpart of Lite, but it is a
  micro-engine for fullscreen effects, sprites and dynamic textures, with no meshes, materials or
  thin instances. It can't draw these panels.
- **three.js with its WebGPU renderer, which falls back to WebGL itself.** That gives one engine
  with both backends, but it is a different engine from the rest of the stack: the replay and
  heatmap drivers are Babylon. The panels would be rewritten anyway, for a smaller size gain.
