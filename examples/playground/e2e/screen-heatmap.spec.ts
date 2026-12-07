import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { bootEngine, matchProject, openControls, readSessionEvents } from "./helpers/capture.js";

/**
 * The heatmap over the scene, with `showScreenHeatmap` from `@uptimizr/heatmap/screen`.
 *
 * A visitor clicks a box. The collector's click rays, shown over the same scene, must be where the box
 * is, stay on it when the camera moves, and not get in the way of the next click and its capture.
 */

interface Click {
  type: string;
  hitMesh?: string;
  hitPoint?: [number, number, number];
}

async function readClicks(request: APIRequestContext, sessionId: string): Promise<Click[]> {
  const events = (await readSessionEvents(request, sessionId)) as unknown as Click[];
  return events.filter((event) => event.type === "pointer_click");
}

/** Waits until the session has this many stored clicks, and returns the last one. */
async function lastClick(
  request: APIRequestContext,
  sessionId: string,
  count: number,
): Promise<Click> {
  let clicks: Click[] = [];
  await expect
    .poll(async () => (clicks = await readClicks(request, sessionId)).length, { timeout: 20_000 })
    .toBe(count);
  return clicks.at(-1)!;
}

/** The middle of the white pixels on the overlay, which is the hottest spot. */
function findHeat(): { x: number; y: number } | null {
  const overlay = document.querySelector<HTMLCanvasElement>("canvas[data-uptimizr-overlay]");
  if (!overlay) return null;
  const { width, height } = overlay;
  const { data } = overlay.getContext("2d")!.getImageData(0, 0, width, height);
  const sum = { x: 0, y: 0, pixels: 0 };
  for (let i = 0; i < width * height; i++) {
    if (Math.min(...data.subarray(i * 4, i * 4 + 3)) < 200) continue;
    sum.x += (i % width) + 0.5;
    sum.y += Math.floor(i / width) + 0.5;
    sum.pixels += 1;
  }
  return sum.pixels === 0 ? null : { x: sum.x / sum.pixels, y: sum.y / sum.pixels };
}

/** Waits until heat is drawn and rests, as a dragged camera glides on. */
async function settledHeat(page: Page): Promise<{ x: number; y: number }> {
  let last: { x: number; y: number } | null = null;
  await expect
    .poll(async () => {
      await page.evaluate(async () => {
        for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
      });
      const now = await page.evaluate(findHeat);
      const rests = now !== null && now.x === last?.x && now.y === last.y;
      last = now;
      return rests;
    })
    .toBe(true);
  return last!;
}

async function orbit(page: Page): Promise<void> {
  const { width, height } = page.viewportSize()!;
  await page.mouse.move(width * 0.55, height * 0.75);
  await page.mouse.down();
  await page.mouse.move(width * 0.55 - 120, height * 0.75 + 40, { steps: 8 });
  await page.mouse.up();
}

for (const engine of ["babylon", "three", "playcanvas", "babylon-lite"] as const) {
  test(`[${engine}] shows clicks over the scene, on the object that was clicked`, async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    await matchProject(page, engine);
    const sessionId = await bootEngine(page, engine);
    // Other specs click in the same scene, so look at this visitor only.
    await page.route("**/api/v1/heatmaps/**", (route) =>
      route.continue({ url: `${route.request().url()}&session=${sessionId}` }),
    );

    const { width, height } = page.viewportSize()!;
    const box = { x: width / 2 + 10, y: height / 2 };
    await page.mouse.move(box.x, box.y, { steps: 4 });
    await page.mouse.click(box.x, box.y);
    const first = await lastClick(request, sessionId, 1);
    expect(first.hitMesh).toBe("box-2");

    await openControls(page);
    const overlay = page.locator("canvas[data-uptimizr-overlay]");
    await page.locator("#screenHeatmap").selectOption("clicks");
    const before = await settledHeat(page);
    expect(Math.hypot(before.x - box.x, before.y - box.y)).toBeLessThan(4);

    // Click where the heat is after a camera move: it must still be on the same spot of the box.
    await orbit(page);
    const after = await settledHeat(page);
    expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeGreaterThan(5);
    await page.mouse.click(after.x, after.y);
    const second = await lastClick(request, sessionId, 2);
    expect(second.hitMesh).toBe("box-2");
    const off = second.hitPoint!.map((value, i) => value - first.hitPoint![i]!);
    expect(Math.hypot(...off)).toBeLessThan(0.2);

    // Pointer positions belong to the canvas: the camera doesn't move them.
    await page.locator("#screenHeatmap").selectOption("pointer");
    const still = await settledHeat(page);
    await orbit(page);
    const moved = await settledHeat(page);
    // Not the whole picture: the GPU doesn't round the faintest pixels the same way each time.
    expect(Math.hypot(moved.x - still.x, moved.y - still.y)).toBeLessThan(1);

    await page.locator("#screenHeatmap").selectOption("");
    await expect(overlay).toHaveCount(0);
  });
}
