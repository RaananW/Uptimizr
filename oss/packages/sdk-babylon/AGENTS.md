# AGENTS.md — @uptimizr/babylon

> Packaged agent guide. For the human reference see [README.md](./README.md); for design
> rationale see the project ADRs at https://github.com/RaananW/Uptimizr/tree/main/docs/adr.

## What this package is

The Babylon.js connector for Uptimizr. It registers as an `@uptimizr/sdk-core` **collector** and
captures camera pose (view-direction heatmap), pointer move/click (screen heatmaps), mesh picks
(object engagement), and FPS (perf).

`@babylonjs/core` is a **peer dependency** — every Babylon import is type-only, so the connector
reads the host application's scene by duck typing and never bundles or mutates it.

## Install

```bash
pnpm add @uptimizr/babylon
# @babylonjs/core is a peer dependency provided by your app.
```

## Canonical usage

```ts
import { trackScene } from "@uptimizr/babylon";

const client = trackScene(scene, {
  projectId: "your-project",
  endpoint: "https://collect.example.com",
});
// ... later
await client.stop("manual");
```

`trackScene` returns the `@uptimizr/sdk-core` `UptimizrClient`, so you can read
`client.sessionId`, emit custom events, or stop it.

### Advanced (compose it yourself)

```ts
import { UptimizrClient } from "@uptimizr/sdk-core";
import { babylonCollector, readDeviceCaps } from "@uptimizr/babylon";

const client = new UptimizrClient({
  projectId: "your-project",
  endpoint: "https://collect.example.com",
});
client.use(babylonCollector({ scene }));
client.start({ device: readDeviceCaps(scene) });
```

## Capture knobs

`sampleCameraMs`, `samplePerfMs`, `pointerMoveThrottleMs`, `hoverDwell` (`minDwellMs`,
`meshes`, `pickIntervalMs`), and a `capture` toggle map. The
`sampling` profile sets per-channel fidelity in Hz (`0` = off, `"frame"` = every tick) for
continuous channels only — camera, pointer move, perf (ADR 0012). Discrete events (clicks, picks,
custom) are always captured.

## Rules for agents

- Treat `@babylonjs/core` as a peer dependency; keep Babylon imports **type-only**.
- Emit only `@uptimizr/schema` events; do not redefine event shapes.
- Pointer/mesh events carry an input `source` (`mouse`/`touch`/`pen`, ADR 0011) — do not strip it.
- Never read `PointerInfo.pickInfo` on a pointer move: it triggers Babylon's lazy move pick,
  whose predicate skips ordinary meshes. The connector picks moves itself with `scene.pick`,
  only for moves it records (throttled `pointer_move`, `hoverDwell.pickIntervalMs` for hover,
  one centre pick per frame under pointer lock), and never sets `pointerMovePredicate`,
  `constantlyUpdateMeshUnderPointer` or `enablePointerMoveEvents` on the host scene.
- Never subscribe the pointer observer to `POINTERDOUBLETAP` (or with the default all-types
  mask): asking for double taps turns on Babylon's double-click detection, which then reports
  every second quick click as a double tap instead of a tap, for the host app too. The connector
  adds a double-tap observer only once the app already listens for them.
- World-space values leave this package in the canonical frame (left-handed, y-up; ADR 0018). A host
  may set `scene.useRightHandedSystem`, so convert every one with `toWorldVec3` or the `toCanonical*`
  helpers and `sceneHandedness(scene)`, read when the value is sampled. A camera or XR pointer looks
  along local −Z there, not +Z. `rightHanded.test.ts` builds one scene in both frames and compares
  what is sent; add new world-space values to it.
- To support another engine, create a sibling package depending only on `@uptimizr/sdk-core` and
  `@uptimizr/schema`; see the repo `add-connector` skill.

## More

- Package reference: [README.md](./README.md)
- Integration guide: https://github.com/RaananW/Uptimizr/blob/main/docs/integration.md
