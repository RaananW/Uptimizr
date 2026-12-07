---
kind: feature
packages:
  - "@uptimizr/sdk-core"
  - "@uptimizr/babylon"
  - "@uptimizr/babylon-lite"
  - "@uptimizr/three"
  - "@uptimizr/r3f"
  - "@uptimizr/playcanvas"
  - "@uptimizr/web-export"
  - "@uptimizr/unity"
  - "@uptimizr/godot"
  - "@uptimizr/unreal"
docs:
  - /docs/guides/sessions/
---

You can now pause capture with `client.pause()` and `client.resume()` without ending the session. Use it
while your app replays a session or runs a cutscene, so a camera your app moves isn't recorded as the
visitor's.
