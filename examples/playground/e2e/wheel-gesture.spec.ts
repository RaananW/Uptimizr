import { expect, test } from "@playwright/test";

import { bootEngine, readSessionEvents, waitForEventTypes } from "./helpers/capture.js";

/**
 * Mouse-wheel zoom is a camera gesture (ADR 0060, issue #500). A burst of wheel
 * events is one bracket, closed after a short pause, and classified like a
 * pointer bracket. Every playground camera dollies on the wheel:
 *
 * - Babylon's `ArcRotateCamera` changes its radius, so the dolly carries a
 *   `zoomRatio` (start radius / end radius).
 * - three.js `OrbitControls` and the PlayCanvas demo controller move a camera
 *   with no known pivot along its view, so the dolly has no `zoomRatio`.
 *
 * The PlayCanvas demo moves the camera inside its own `wheel` listener, which it
 * registers before the connector does. The connector listens in the capture
 * phase, so it still snapshots the camera before the first step.
 *
 * Drives the real browser → SDK → collector round trip. Babylon Lite is
 * WebGPU-only (no adapter in headless Chromium); its coverage is the connector's
 * unit test.
 */
const WHEEL_ENGINES = ["babylon", "three", "playcanvas"] as const;

interface GestureEvent {
  type: string;
  kind?: string;
  zoomRatio?: number;
  panDist?: number;
}

for (const engineId of WHEEL_ENGINES) {
  test(`[${engineId}] a wheel zoom records a dolly camera gesture`, async ({ page, request }) => {
    const sessionId = await bootEngine(page, engineId);
    const { width, height } = page.viewportSize() ?? { width: 1280, height: 720 };
    await page.mouse.move(Math.round(width * 0.5), Math.round(height * 0.52));

    // One burst of three small steps towards the scene: a single bracket. The
    // steps stay small because the playground's Babylon camera has no radius
    // limit, and its inertia would carry full notches through the target.
    for (let i = 0; i < 3; i += 1) {
      await page.mouse.wheel(0, -40);
    }

    await waitForEventTypes(request, sessionId, ["camera_gesture"]);
    const events = (await readSessionEvents(request, sessionId)) as unknown as GestureEvent[];
    const gestures = events.filter((e) => e.type === "camera_gesture");
    expect(gestures).toHaveLength(1);
    const [gesture] = gestures;
    expect(gesture?.kind).toBe("dolly");
    expect(gesture).not.toHaveProperty("panDist");
    if (engineId === "babylon") {
      // Moved in: the radius shrank, so start / end is above 1.
      expect(gesture?.zoomRatio).toBeGreaterThan(1);
    } else {
      expect(gesture).not.toHaveProperty("zoomRatio");
    }
  });
}
