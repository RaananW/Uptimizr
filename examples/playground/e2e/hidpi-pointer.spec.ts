import { expect, test } from "@playwright/test";

import { bootEngine, enableAllCapture, readSessionEvents } from "./helpers/capture.js";

/**
 * Pointer screen coordinates on a high-DPI display (#414), end to end.
 *
 * The playground's Babylon engine uses `adaptToDeviceRatio`, so at a device scale
 * factor of 2 it renders at twice the CSS size (hardware scaling level 0.5).
 * Babylon's `scene.pointerX/Y` stay in CSS pixels. A `pointer_click`'s `screen`
 * must therefore be the click's fraction of the canvas in CSS pixels; normalising
 * by the render size instead would halve it and squash the pointer heatmap into
 * the top-left quarter.
 *
 * The pointer-lock centre pick is covered by the connector's unit tests: headless
 * Chromium does not grant Pointer Lock reliably.
 */

test.use({ deviceScaleFactor: 2 });

interface PointerEvent {
  type: string;
  screen?: [number, number];
}

test("babylon pointer_click screen is normalised by the CSS canvas size at DPR 2", async ({
  page,
  request,
}) => {
  await enableAllCapture(page, "babylon");
  const sessionId = await bootEngine(page, "babylon");

  const canvas = page.locator("#renderCanvas");
  // Precondition: the drawing buffer really is larger than the CSS box, so this
  // spec exercises a hardware scaling level other than 1.
  await expect
    .poll(() => canvas.evaluate((el: HTMLCanvasElement) => el.width / el.clientWidth))
    .toBeCloseTo(2, 1);

  // Find a point near the bottom-right of the canvas that no overlay covers, so
  // the click reaches Babylon. Fractions are of the canvas's CSS box.
  const target = await canvas.evaluate((el: HTMLCanvasElement) => {
    const rect = el.getBoundingClientRect();
    const candidates: Array<[number, number]> = [
      [0.85, 0.85],
      [0.8, 0.9],
      [0.9, 0.8],
      [0.75, 0.8],
      [0.8, 0.7],
      [0.7, 0.75],
    ];
    for (const [fx, fy] of candidates) {
      const x = Math.round(rect.left + rect.width * fx);
      const y = Math.round(rect.top + rect.height * fy);
      if (document.elementFromPoint(x, y) === el) {
        return { x, y, fx: (x - rect.left) / rect.width, fy: (y - rect.top) / rect.height };
      }
    }
    return null;
  });
  expect(target, "a point in the lower-right canvas should be uncovered").not.toBeNull();
  const { x, y, fx, fy } = target!;

  await page.mouse.move(x, y, { steps: 4 });
  await page.mouse.click(x, y);

  let click: PointerEvent | undefined;
  await expect
    .poll(
      async () => {
        const events = (await readSessionEvents(request, sessionId)) as PointerEvent[];
        click = events.filter((e) => e.type === "pointer_click" && e.screen).at(-1);
        return click !== undefined;
      },
      { timeout: 20_000 },
    )
    .toBe(true);

  const [sx, sy] = click!.screen!;
  // Normalised by render pixels this would come back near (fx / 2, fy / 2).
  expect(sx).toBeCloseTo(fx, 2);
  expect(sy).toBeCloseTo(fy, 2);
});
