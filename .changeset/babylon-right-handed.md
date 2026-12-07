---
"@uptimizr/babylon": minor
"@uptimizr/schema": minor
---

Convert the data of right-handed Babylon scenes. In a scene with `useRightHandedSystem = true` the connector sent raw coordinates, so world heatmaps, gaze, scene proxies and session replay were mirrored along Z, and WebXR controller rays also pointed backwards. Every world-space value is now converted to the left-handed frame all other connectors use. Left-handed scenes send the same data as before, with one exception: `babylonBoundaryCollector` sent the headset position mirrored along Z in left-handed scenes, because WebXR poses are always right-handed. New `xr_boundary_proximity` events are correct; stored ones stay mirrored.

`session_start.connector.worldFrame: "canonical"` is a new optional field that marks converted sessions. `babylonArPlacementCollector` takes a new `scene` option, which a right-handed scene must pass.

**If your scene is right-handed:** sessions recorded before this version stay mirrored. Stored events are not changed, and a heatmap that covers old and new sessions mixes both. Use a time range after the update, or a new scene id or project. Upload the scene proxy again, register scene regions again with Z negated (`[minX, minY, -maxZ, maxX, maxY, -minZ]`), and update `@uptimizr/heatmap` together with this package.
