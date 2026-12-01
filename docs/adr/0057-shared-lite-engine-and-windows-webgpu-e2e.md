# ADR 0057: One shared Babylon Lite engine per page, and WebGPU E2E on Windows

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Project owner, engineering
- **Amended:** 2026-12-01. The first version said headless Chromium on Linux destroys every
  WebGPU device when it is created, and that its adapter runs out after a few devices. Both were
  wrong; the Context below gives the cause found since. The decision is unchanged.

## Context

ADR 0056 moved the 3D panels to Babylon Lite over WebGPU. The first port created one Lite engine
per panel, and a Lite engine owns one GPU device, so the overview asked for one device per panel:
nine with every 3D panel shown.

Once more than the world heatmap panels were on Lite, the `chromium-webgpu` E2E project failed in
CI. Some panels got no adapter ("WebGPU adapter not available"), and others failed to create
buffers on a device that was already gone, so they fell back to core.

Reproducing it in the Playwright Linux image (`mcr.microsoft.com/playwright`, with
`--enable-unsafe-webgpu --use-angle=swiftshader`) with plain WebGPU, no Lite, showed the cause. A
device can be created, given every optional feature Lite requests, and used to configure a canvas.
The first `getCurrentTexture()` on that canvas, which every rendered frame starts with, loses the
device (reason `destroyed`, with no `destroy()` call). After a few such losses
`requestAdapter()` starts returning `null`; without presenting, twelve devices in a row get an
adapter, so there is no device limit. This holds for the default headless shell and for full
Chromium in new headless mode. The same steps on Windows keep the device alive and render. It is
also why WebGPU canvases come out blank in Linux screenshots.

ADR 0056 §9 ran the `chromium-webgpu` project on Linux CI and asserted only which backend drew a
panel, on the grounds that Linux never composites a WebGPU canvas. Its passing runs were incidental:
with one device per panel, each panel lost only its own device after its first frame, and the
tests ended before anything touched it again. A shared engine lost every panel's device at once.

## Decision

1. **The Lite panels on a page share one engine.** `render/liteEngine.ts` creates it lazily on a
   hidden 1×1 offscreen canvas. It is reference-counted and disposed with its device when the last
   panel releases it. Each panel attaches its canvas as a surface of that engine (`createSurface`)
   and renders only its own surface (`renderFrame(engine, delta, [surface])`). The page holds one
   GPU device however many panels it shows, and panels share device-scoped resources (pipelines,
   buffers, textures). No panel calls `createEngine`.
2. **The WebGPU E2E project runs on Windows.** A `windows-latest` job (`e2e-webgpu`) runs the
   `chromium-webgpu` project. The Linux shards run only the default project, which exercises the
   core fallback. The required `E2E (Playwright)` check waits for both.

## Consequences

### Positive

- One device per page instead of one per panel: less GPU memory, and pipelines, buffers and
  textures shared between panels.
- The Lite specs run where WebGPU works, so they test the Lite path for real.

### Negative / trade-offs

- A lost device takes every Lite panel on the page down at once, where it used to take one.
- The Windows job is slower than a Linux shard and adds a runner per PR.
- Linux headless WebGPU stays untested until Chromium fixes it.

## Alternatives considered

- **Keep one engine per panel.** Lite allows one engine per device, so panels can't share a device
  any other way. It multiplies GPU memory and the per-device pipelines and buffers.
- **Keep the WebGPU project on Linux and relax its assertions.** The devices there die on their
  first frame, so the project would test nothing.
- **Recreate the shared engine whenever a build fails on a lost device.** That would hide real
  device loss, and in Linux CI it would keep failing anyway.
