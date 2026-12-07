import { chromium, expect, test, type Page } from "@playwright/test";

import type { CameraView, PlaygroundTestControl } from "../src/engine.js";
import { PLAYGROUND_URL } from "./constants.js";
import { bootEngine, openControls, readSessionEvents } from "./helpers/capture.js";

/**
 * Follow a visitor live in one's own scene, with `replaySession` from
 * `@uptimizr/replay/babylon`, `/three` and `/babylon-lite` (ADR 0058).
 *
 * One browser visits the playground. A second one opens the same scene with `?follow=<sessionId>`, reads
 * the session with a token for just that session, and must show what the visitor sees, draw their
 * pointer, record nothing itself, and work as before once the replay is stopped.
 */

/** What the visitor does takes about 8 s to show: until the next flush, and then the live delay. */
const ARRIVAL = { timeout: 30_000 };

const view = (page: Page): Promise<CameraView> =>
  page.evaluate(() =>
    (
      window as unknown as { __playgroundTest: PlaygroundTestControl }
    ).__playgroundTest.cameraView(),
  );

/** The largest difference between two views, in world units. */
const distance = (a: CameraView, b: CameraView): number =>
  Math.max(
    ...[...a.position, ...a.direction].map((v, i) =>
      Math.abs(v - [...b.position, ...b.direction][i]!),
    ),
  );

/** Waits until a dragged camera has come to rest, and returns its view. */
async function settledView(page: Page): Promise<CameraView> {
  let last = await view(page);
  await expect
    .poll(async () => {
      // Count in frames: on a slow machine, two reads may otherwise see the same one.
      await page.evaluate(async () => {
        for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
      });
      const now = await view(page);
      const moved = distance(now, last);
      last = now;
      return moved;
    })
    .toBeLessThan(1e-4);
  return last;
}

/** Within 1.6 px. */
const closeTo = (px: number): number => expect.closeTo(px, -0.5) as number;

const at = (page: Page, fx: number, fy: number): [number, number] => {
  const { width, height } = page.viewportSize()!;
  return [Math.round(width * fx), Math.round(height * fy)];
};

async function drag(page: Page): Promise<void> {
  const [x, y] = at(page, 0.55, 0.7);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 150, y + 30, { steps: 8 });
  await page.mouse.up();
}

/** The center of the overlay pixels with the cursor's color, within 40 px of a point. */
function findCursor([x, y]: [number, number]): { x: number; y: number } | null {
  const overlay = document.querySelector<HTMLCanvasElement>("canvas[data-uptimizr-overlay]");
  if (!overlay) return null;
  const { data } = overlay.getContext("2d")!.getImageData(x - 40, y - 40, 80, 80);
  const found: [number, number][] = [];
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = data.subarray(i, i + 3);
    if (r === 168 && g === 85 && b === 247) found.push([(i / 4) % 80, Math.floor(i / 320)]);
  }
  if (found.length < 20) return null;
  const mean = (axis: 0 | 1): number => found.reduce((sum, p) => sum + p[axis], 0) / found.length;
  return { x: x - 40 + mean(0), y: y - 40 + mean(1) };
}

/** Notes where each click ripple is drawn. One lasts 700 ms, which a slow test could miss. */
function recordRipples(): void {
  const drawn = ((window as unknown as { ripples: number[][] }).ripples = []) as number[][];
  const { arc, stroke } = CanvasRenderingContext2D.prototype;
  let center: number[] = [];
  CanvasRenderingContext2D.prototype.arc = function (...args) {
    center = args.slice(0, 2) as number[];
    arc.apply(this, args);
  };
  CanvasRenderingContext2D.prototype.stroke = function (this: CanvasRenderingContext2D) {
    if (this.strokeStyle === "#ff3d71") drawn.push(center.map(Math.round));
    stroke.call(this);
  };
}
const ripples = (page: Page): Promise<number[][]> =>
  page.evaluate(() => (window as unknown as { ripples: number[][] }).ripples);

for (const engine of ["babylon", "three", "babylon-lite"] as const) {
  test(`[${engine}] a second browser follows a visitor live in its own scene`, async ({
    page: visitor,
    request,
    launchOptions,
  }, { project }) => {
    test.skip(
      (engine === "babylon-lite") !== (project.name === "chromium-webgpu"),
      "Babylon Lite needs WebGPU, and runs in the Playwright project that has it.",
    );
    test.setTimeout(120_000);
    if (engine === "babylon-lite") {
      // WebGPU renders in software here, and two pages of the usual size are too slow for CI.
      test.setTimeout(240_000);
      await visitor.setViewportSize({ width: 800, height: 600 });
    }
    const sessionId = await bootEngine(visitor, engine);
    const home = await settledView(visitor);

    // Its own browser, so that the two pages don't wait for each other.
    const browser = await chromium.launch(launchOptions);
    try {
      const follower = await browser.newPage({ viewport: visitor.viewportSize() });
      await follower.addInitScript(recordRipples);
      const loaded = follower.waitForRequest((r) => r.url().includes(`/sessions/${sessionId}/`));
      // The session must be stored before anyone can open it.
      await expect
        .poll(async () => (await readSessionEvents(request, sessionId)).length)
        .toBeGreaterThan(0);
      await follower.goto(`${PLAYGROUND_URL}/?engine=${engine}&e2e=1&follow=${sessionId}`);
      const canvas = follower.locator("#renderCanvas");
      await expect(canvas).toHaveAttribute("data-replay", "playing");
      const started = await follower.evaluate(() => Date.now());
      const headers = (await loaded).headers();
      expect(headers.authorization).toMatch(/^Bearer /);
      expect(headers["x-api-key"]).toBeUndefined();

      // The visitor turns the camera, clicks the box in the middle and then rests the pointer elsewhere.
      await drag(visitor);
      const seen = await settledView(visitor);
      expect(distance(seen, home)).toBeGreaterThan(0.5);
      const box = at(visitor, 0.5, 0.5);
      const rest = at(visitor, 0.6, 0.66);
      await visitor.mouse.move(...box, { steps: 4 });
      await visitor.mouse.click(...box);
      await visitor.mouse.move(...rest, { steps: 4 });

      // The follower sees it.
      await expect(canvas).toHaveAttribute("data-replay-clicks", "1", ARRIVAL);
      await expect
        .poll(async () => distance(await view(follower), seen), ARRIVAL)
        .toBeLessThan(0.01);
      await expect
        .poll(async () => {
          // Moves are sampled, so the one that got here may not have been recorded.
          await visitor.mouse.move(rest[0] + 1, rest[1]);
          await visitor.mouse.move(...rest);
          return follower.evaluate(findCursor, rest);
        }, ARRIVAL)
        .toEqual({ x: closeTo(rest[0]), y: closeTo(rest[1]) });
      await expect.poll(() => ripples(follower)).not.toEqual([]);
      for (const [x, y] of await ripples(follower)) {
        expect([x, y]).toEqual([closeTo(box[0]), closeTo(box[1])]);
      }

      // Its own user can't move the camera meanwhile.
      await drag(follower);
      expect(distance(await settledView(follower), seen)).toBeLessThan(0.01);

      // Stopping gives the scene back: the view from before, the controls and the capture.
      await openControls(follower);
      const stopped = await follower.evaluate(() => Date.now());
      await follower.locator("#replayStopButton").click();
      await expect(canvas).not.toHaveAttribute("data-replay");
      await expect(follower.locator("canvas[data-uptimizr-overlay]")).toHaveCount(0);
      expect(distance(await view(follower), home)).toBeLessThan(1e-3);
      await drag(follower);
      expect(distance(await settledView(follower), home)).toBeGreaterThan(0.5);

      const ownId = (await follower.locator("#sessionId").textContent())!;
      let own: number[] = [];
      await expect
        .poll(async () => {
          own = (await readSessionEvents(request, ownId)).map((e) => e.ts);
          return own.some((ts) => ts > stopped);
        })
        .toBe(true);
      expect(own.filter((ts) => ts > started && ts < stopped)).toEqual([]);
    } finally {
      await browser.close();
    }
  });
}
