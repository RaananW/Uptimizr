---
title: What is 3D analytics?
description: 3D analytics measures what people look at, click and ignore inside a WebGL, WebGPU or WebXR scene, and how well that scene runs on their devices.
lastUpdated: 2026-12-02
---

**3D analytics measures how people behave inside a 3D scene**: where they look, which objects they
touch, where they go, what they never notice, and how well the scene runs on their device. It does
for product viewers, configurators, browser games, digital twins and WebXR apps what web analytics
does for pages.

Page-based analytics can't do this on its own. A scene built with three.js, Babylon.js, PlayCanvas
or another WebGL or WebGPU engine renders into a single `<canvas>`, so there are no links, buttons
or sections for a page tool to observe. It can tell you someone opened the page, but not that they
orbited the product twice and never found the engraving on the back.

## Why you need 3D analytics

A 3D experience costs more to build than a page, and the reasons it succeeds or fails happen inside
the canvas. Without measuring there, a team is left guessing:

- **Attention.** You chose a default camera angle and placed the hotspots. Are visitors seeing the
  parts you designed for, or orbiting straight past them?
- **Discoverability.** Objects that look clickable but aren't, and features nobody finds, never show
  up in a pageview count. Dead clicks and blind spots do.
- **Performance on real devices.** A scene that runs at 60 FPS on your workstation can run at 15 on
  a mid-range phone, and slow scenes lose visitors. Only field data shows which devices, GPUs and
  camera positions suffer, and whether WebGPU or the WebGL fallback is faster for your audience.
- **Outcomes.** Whether people complete a configuration, reach the next level or add to cart depends
  on what happened in the scene before they left.
- **Debugging.** When someone reports a problem, replaying their session in your own scene shows
  what they did, without recording video of their screen.

## How it works

A small connector runs inside your engine, next to your scene. It reads the camera, pointer,
picked meshes and frame rate from the engine itself, and sends them as ordered, timestamped events
to a collector. The collector turns those events into heatmaps, rankings, funnels, performance
reports and replays.

|                                   | Page analytics                      | Session recording        | 3D analytics                             |
| --------------------------------- | ----------------------------------- | ------------------------ | ---------------------------------------- |
| What it observes                  | Pages, links and DOM events         | The page's pixels or DOM | The scene: camera, meshes, frames        |
| Knows which 3D object was clicked | No                                  | No                       | Yes, by mesh name                        |
| Knows where the camera looked     | No                                  | No                       | Yes, as direction and gaze               |
| Measures real-user FPS            | No                                  | No                       | Yes, by device and position in the scene |
| Replays a session                 | No                                  | As video, often blank    | In your own scene, from events           |
| Examples                          | Google Analytics, PostHog, Mixpanel | Session replay tools     | Uptimizr, Cognitive3D                    |

These tools work well together: keep page analytics for acquisition and conversions, and use 3D
analytics for what happens in the canvas.

## What 3D analytics measures

| Question                                  | Signal                                   | Uptimizr guide                                                               |
| ----------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------- |
| What do people look at?                   | Camera direction and view coverage       | [Concepts](/docs/concepts/)                                                  |
| Which objects do they click?              | Raycast hits on named meshes             | [Track 3D object interactions](/docs/guides/mesh-tracking/)                  |
| What looks clickable but isn't?           | Hover dwell, dead clicks and rage clicks | [Track 3D object interactions](/docs/guides/mesh-tracking/)                  |
| What do they never notice?                | On-screen time with no engagement        | [Blind spots](/docs/guides/mesh-tracking/#blind-spots--never-noticed-meshes) |
| Where do they go?                         | Camera position, paths and scene changes | [Multi-scene experiences](/docs/guides/multi-scene/)                         |
| Does it run well on their device?         | FPS, frame time and long frames          | [Real-user performance](/docs/guides/performance/)                           |
| What happened in this particular session? | An ordered stream of scene events        | [Session replay](/docs/guides/replay/)                                       |
| Can I just ask a question?                | An AI agent reading those same metrics   | [Ask an AI agent](/docs/learn/ai-agent-3d-analytics/)                        |

## Guides by goal

- [Ask an AI agent about your 3D analytics](/docs/learn/ai-agent-3d-analytics/): connect Claude or
  another MCP client and ask questions in plain English.
- [The complete guide to analytics for three.js apps](/docs/learn/threejs-analytics/): what to
  measure in a three.js scene, how to capture it and how to read it.
- [The complete guide to analytics for Babylon.js apps](/docs/learn/babylonjs-analytics/): mesh
  clicks, gaze, frame-time percentiles, shader stalls, WebGPU and replay in a Babylon.js scene.
- [Analytics for React Three Fiber apps](/docs/learn/react-three-fiber-analytics/): one component
  inside `<Canvas>`, plus custom events, consent and Next.js.
- [Heatmaps for three.js scenes](/docs/learn/threejs-heatmaps/): click, view-direction, gaze and
  floor-plan heatmaps, and drawing one in your own scene.
- [Track which objects users click in three.js](/docs/learn/track-object-clicks-threejs/): build it
  with a raycaster, or use a connector.
- [Why Google Analytics can't see inside a 3D scene](/docs/learn/google-analytics-3d-scenes/): what
  GA4 can and can't tell you, and how to use both.
- [Session replay for WebGL and 3D scenes](/docs/learn/webgl-session-replay/): recording pixels
  compared with re-driving events.
- [Measure real-user FPS in WebGL](/docs/learn/webgl-real-user-performance/): why your own GPU isn't
  a useful benchmark.
- [Analytics for WebGPU apps](/docs/learn/webgpu-analytics/): WebGPU adoption, the WebGL2 fallback,
  device loss and FPS by graphics API.
- [Analytics for 3D product configurators](/docs/learn/3d-product-configurator-analytics/): which
  options get attention, and where shoppers stop.
- [Analytics for Unity, Godot and Unreal web exports](/docs/learn/unity-godot-unreal-web-analytics/):
  what you can capture with and without engine code.
- [Uptimizr vs Cognitive3D](/docs/learn/cognitive3d-alternative/): how to choose between them.
- [Uptimizr vs PostHog and Mixpanel](/docs/learn/posthog-mixpanel-3d-analytics/): what product
  analytics sees inside a canvas, and how to use both.

## Try it

Uptimizr is an open-source, self-hosted implementation of everything above. You can
[try the live demo](https://demo.uptimizr.com) in your browser with no server, or follow the
[Quickstart](/docs/quickstart/) to add it to your own scene.
