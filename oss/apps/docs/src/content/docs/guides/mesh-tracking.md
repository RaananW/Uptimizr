---
title: Track 3D object interactions
description: Measure which meshes people click, look at and hesitate over, and find the objects nobody notices.
lastUpdated: 2026-12-28
---

Uptimizr can attribute interaction and attention to the **objects** in your scene, not just to screen
coordinates. There are four distinct mechanisms, from always-on to fully opt-in.

## Mesh interactions (`mesh_interaction`) — on by default

Every click/tap that hits geometry emits a `mesh_interaction` carrying the mesh name and the world hit
point. This powers the **most-interacted meshes** view. It's on by default; disable with
`capture.meshPicks: false`.

Read it back via `GET /api/v1/meshes/top`:

```http
GET /api/v1/meshes/top?since=...&limit=20
x-api-key: your-project-api-key
```

This endpoint takes no `scene` filter and ignores one. For a single scene, read
`GET /api/v1/meshes/sources?scene=...` or the [query DSL](/docs/api/query/#one-query-endpoint-the-query-dsl)
with `"segment": { "scene": "lobby" }`.

:::caution
Mesh attribution relies on your meshes having **stable names**. Procedurally-generated or clone-suffixed
names (`Box.001`, `Box.002`, …) fragment the ranking. Give interactive meshes deliberate, stable names.
:::

## Texture-space attention (`uv`) — automatic

Which _region of a single mesh_ draws the eye? When a pointer/gaze ray hits geometry, the connector reads
the hit's **UV (texture) coordinate** from the raycast result (Babylon `PickingInfo.getTextureCoordinates()`)
and attaches it as an optional `uv: [u, v]` on `pointer_click`, `mesh_interaction`, and `hover_dwell`. It's
the per-mesh, texture-space companion to the world-space heatmap — think "which part of the product label do
people click".

There's nothing to configure: `uv` rides the existing `meshPicks` / `clicks` / `hoverDwell` channels and is
simply omitted when the engine can't resolve a coordinate (a mesh with no UVs, a miss, or a connector that
doesn't expose it yet). Values are **not clamped** to `[0, 1]` — they follow the engine under texture
wrapping/tiling. The field rides in the event `payload`, so there's no schema migration.

Read a per-mesh UV grid back via `GET /api/v1/heatmaps/mesh-uv` (the `mesh` param is required):

```http
GET /api/v1/heatmaps/mesh-uv?mesh=product-hero&bins=40&since=...
x-api-key: your-project-api-key
```

It returns the same `{ gx, gy, count }` bins as the 2D pointer heatmap, and the dashboard's **Mesh UV
heatmap** panel renders it with an interactive mesh picker (defaulting to the most-interacted mesh).

## Object dwell (`meshVisibility`) — opt-in

How long was an object actually **on screen**, and how long did the viewer **look at** it? Off by
default for privacy. When enabled, the connector emits one **bucketed** `mesh_visibility`
summary per tracked object per window (never per frame):

```ts
trackScene(scene, {
  // ...
  capture: { meshVisibility: true }, // this is what turns it on
  meshVisibility: {
    windowMs: 5000, // one summary per object every 5 s (default)
    meshes: ["product-hero"], // allowlist; omit to track all visible meshes
    maxMeshes: 50, // cap when no allowlist is given (default)
    centeredAngleDeg: 12, // "looking at it" half-angle (default)
    boundingBox: true, // ride each object's world AABB along (off by default)
  },
});
```

The `meshVisibility` object is a `trackScene` option on Babylon. On three.js, PlayCanvas and Babylon
Lite, `trackScene` takes `capture.meshVisibility` only; pass the object to the connector's collector
to tune it.

Each summary carries `visibleMs` (time in view), `centeredMs` (time within `centeredAngleDeg` of the
camera-forward axis), and `maxScreenFraction` (peak apparent size, 0–1).

With `boundingBox: true`, a summary may also carry `bounds` — the object's world-space AABB
`[minX, minY, minZ, maxX, maxY, maxZ]`. It's sent **once per object** and re-sent only when it
moves/resizes, so the dashboard can render a coarse "ghost" of the scene (one box per object) and lay
dwell heat on it **without** your real geometry. Off by default: it discloses scene layout.

## Hover hesitation (`hover_dwell`) — opt-in

Where do pointer users **hover and hesitate** without clicking? High dwell with few interactions is the
"this looks interactive but isn't (obviously) clickable" signal. Off by default:

```ts
trackScene(scene, {
  // ...
  capture: { hoverDwell: true },
});
```

To tune it, pass a `hoverDwell` object to the connector's collector on a
[hand-built client](/docs/guides/configuration/#advanced-custom-client--beforesend); `trackScene`
does not take it:

```ts
client.use(
  babylonCollector({
    scene,
    capture: { hoverDwell: true },
    hoverDwell: {
      minDwellMs: 500, // ignore pass-overs shorter than this (default)
      meshes: ["product-hero"], // allowlist; omit to track every hovered mesh
      pickIntervalMs: 100, // min gap between hover picks (default); not on Babylon Lite
    },
  }),
);
```

One **bucketed** `hover_dwell` summary is emitted per hover _episode_ (never per frame). An episode ends
when the pointer moves to a different object (or off all geometry), and is **suppressed if the object
was clicked** during the hover — a click is an action, not hesitation. Each event carries `mesh`,
`dwellMs`, and the originating input `source`.

On Babylon, hover works on **any mesh a click can pick** (pickable, visible and enabled, or whatever
your `scene.pointerDownPredicate` admits). You don't need `enablePointerMoveEvents`, an action manager
or `scene.constantlyUpdateMeshUnderPointer`: the connector runs its own read-only pick and never
changes those settings.

On Babylon, three.js and PlayCanvas, the connector picks for hover at most once per `pickIntervalMs`
while the pointer moves, plus once on the next frame after the pointer comes to rest, so a resting
pointer is always resolved and `dwellMs` is accurate to about `pickIntervalMs`. A hover that lasts
barely longer than `minDwellMs` can therefore fall on either side of it. react-three-fiber and A-Frame capture
through the three.js connector and always use the default. Babylon Lite has no `pickIntervalMs`: its
hover picks follow `pointerMoveThrottleMs`.

## Blind spots — never-noticed meshes

Which objects **render but nobody notices**? The blind-spots report cross-references what was _seen_
(`mesh_visibility`) against what was _engaged with_ (`mesh_interaction` + `hover_dwell`), surfacing
meshes with lots of on-screen time but little or no interaction — the inverse of the most-interacted /
part-popularity leaderboards. A retail engraving nobody spots, or a game prop/room that renders but
nobody investigates (wasted art budget, or a missed secret area).

It needs **no extra capture** beyond the two opt-in signals above: enable object dwell
(`meshVisibility`) so meshes are recorded as visible, and optionally hover hesitation
(`hoverDwell`) so hovers count as engagement. `mesh_interaction` is on by default.

Read it back via `GET /api/v1/meshes/blind-spots`:

```http
GET /api/v1/meshes/blind-spots?since=...&limit=25
x-api-key: your-project-api-key
```

Each row carries `visible_ms` + `vis_samples` (on-screen time), `interactions` (active picks/hovers),
and `hover_ms` + `hover_episodes` (hesitation). Rows are ranked engagement-ascending then
visibility-descending, so the most-seen-yet-least-touched meshes come first. Only meshes that were
actually visible (`visible_ms > 0`) appear. The dashboard renders this as the **Blind spots** panel.

## Scene actors (`node_transform`) — opt-in

Replay re-drives the visitor's own inputs, but scenes often contain objects that move on their **own** —
an ambient NPC, a sliding door, an elevator, a vehicle, a rigged character's wave. Those are driven by
your animation/AI/physics loop, so by default the session has no memory of where they were. Opt in to
record them as `node_transform` events; [replay](/docs/guides/replay/) **re-applies** (does
not re-simulate) their motion.

Capture is **off by default** and **allowlisted** — there is no "track everything" switch. Declare a
stable `nodeId` → engine-node mapping once via `actors`, then dial each actor under `sampling`:

```ts
trackScene(scene, {
  // ...
  actors: {
    "npc-guard": () => scene.getMeshByName("Guard_root"), // resolver (preferred — robust to load order/clones)
    elevator: "Elevator.001", // engine name/id string
    "showroom-door": doorMeshRef, // direct engine ref
  },
  sampling: {
    // Tier 1 — node/root transform (world frame): locomotion + heading.
    nodes: {
      "npc-guard": 10, // Hz
      elevator: "frame",
    },
    // Tier 2 — skeleton bones (opt-in, skeleton-local; Babylon, three, PlayCanvas).
    bones: {
      "npc-guard": { include: ["mixamorig:RightHand", "mixamorig:LeftHand"], hz: 30 },
      // include: "*" => full rig (explicitly expensive); omit => no bone capture
    },
  },
});
```

`sampling.nodes` / `sampling.bones` keys MUST reference ids declared in `actors`; an unknown id is a
no-op with a dev-mode warning. Tier-1 transforms are sampled in the canonical **world** frame; Tier-2
bone transforms are **skeleton-local** (the only frame portable across differing world placements of the
same rig). Idle suppression applies — a static actor or unmoving bone emits nothing.

### Capturing a subtree

A `sampling.nodes` value may also be an object, so one declared actor stands in for a moving
hierarchy — a glTF whose internal parts animate — without naming every descendant. Each captured
descendant is a `node_transform` carrying a `childPath` relative to the actor.

```ts
sampling: {
  nodes: {
    forklift: { hz: 10, include: "*", maxDepth: 4, maxNodes: 32, exclude: ["Shadow"] },
  },
},
```

| Key        | Default   | Effect                                                                     |
| ---------- | --------- | -------------------------------------------------------------------------- |
| `hz`       | —         | Capture rate for the actor and its descendants (Hz, `"frame"` or `0`).     |
| `include`  | root only | Descendant names to capture, or `"*"` for every descendant under the caps. |
| `maxDepth` | `8`       | How far below the actor to descend (the actor is depth 0).                 |
| `maxNodes` | `64`      | Descendant cap, applied after a deterministic breadth-first walk.          |
| `exclude`  | —         | Descendant names to skip, along with their subtrees.                       |

Subtree capture works on Babylon, three and PlayCanvas. Bones go through `sampling.bones`, and
cameras are refused.

### Engine support

`actors` is engine-typed: the resolver returns that engine's node type — Babylon
`AbstractMesh | TransformNode | null`, three `Object3D | null`, PlayCanvas `Entity | null`. Tier-2 bone
capture works on Babylon, three (`SkinnedMesh.skeleton.bones`), and PlayCanvas
(`skinInstance.bones`). The `babylon-lite` connector supports **Tier 1 only** (no named-bone API).

A resolver runs when capture starts and on every sample after that. While the node is not there yet, return
`null`. If the resolver throws, only that actor misses that sample, and the first error of each actor is logged
as a console warning.

### What may be tracked

The mechanism is "any node that exposes a world transform," but the trackable set is a closed,
normative list:

| Category                                   | Status                           | Notes                                                          |
| ------------------------------------------ | -------------------------------- | -------------------------------------------------------------- |
| Meshes / skinned-mesh root                 | In scope (Tier 1)                | The common case; root transform = locomotion/heading.          |
| Transform-only nodes / groups / pivots     | In scope (Tier 1)                | Often preferred — one stream drives a whole parented assembly. |
| Skeleton bones                             | In scope (Tier 2, opt-in)        | Per-bone allowlist; skeleton-local; needs matching rig.        |
| Moving lights                              | Allowed, default **OFF**         | Replay only matches if the target scene has the same light.    |
| Non-active cameras                         | Allowed, default **OFF** (niche) | Track its parent transform; rarely worth it.                   |
| The active / visitor camera                | **Excluded**                     | Already captured as `camera_sample`; connectors refuse it.     |
| Particle systems                           | Out of scope                     | GPU/simulation-driven, no per-node transform.                  |
| Morph targets / blend shapes               | Out of scope                     | Driven by weight scalars, not a transform.                     |
| Instanced meshes / thin-instances / crowds | Out of scope (v1)                | N transforms in one node; needs an `instanceId` dimension.     |

The active/visitor camera and particle/morph/instance targets are rejected with a dev-mode warning.

## See also

- [Performance & diagnostics](/docs/guides/performance/#world-space-gaze-gaze--opt-in) — world-space **gaze**
  attributes attention to whatever geometry the camera-forward ray hits.
- [Session replay](/docs/guides/replay/#replaying-scene-actors) — move recorded actors in your own scene.
