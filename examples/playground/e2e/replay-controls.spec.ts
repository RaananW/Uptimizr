import { expect, test, type Locator, type Page } from "@playwright/test";

import type * as Replay from "@uptimizr/replay";
import type * as Controls from "@uptimizr/replay/controls";
import type { CameraView, PlaygroundTestControl } from "../src/engine.js";
import { API_KEY, COLLECTOR_URL, PLAYGROUND_URL, PROJECT_ID } from "./constants.js";
import { bootEngine, openControls } from "./helpers/capture.js";

/**
 * `<uptimizr-replay-controls>` from `@uptimizr/replay/controls`: in the scenes of the playground, and on a page
 * of its own with a strict Content-Security-Policy.
 */

const view = (page: Page): Promise<CameraView> =>
  page.evaluate(() =>
    (
      window as unknown as { __playgroundTest: PlaygroundTestControl }
    ).__playgroundTest.cameraView(),
  );

const distance = (a: CameraView, b: CameraView): number =>
  Math.max(...a.position.map((v, i) => Math.abs(v - b.position[i]!)));

const controlsOf = (page: Page) => {
  const group = page.getByRole("group", { name: "Session replay" });
  return {
    group,
    slider: group.getByRole("slider", { name: "Time" }),
    time: group.getByText(" / "),
    button: (name: string | RegExp) => group.getByRole("button", { name, exact: true }),
    speed: group.getByRole("combobox", { name: "Speed" }),
    marks: (kind: string) => group.locator(`path.${kind}`),
  };
};

/** Seconds played, from the text. */
const elapsed = async (time: Locator): Promise<number> => {
  const [minutes, seconds] = (await time.textContent())!.split(" / ")[0]!.split(":").map(Number);
  return minutes! * 60 + seconds!;
};

/** A point on the timeline, from 0 to 1. */
async function pointAt(slider: Locator, fraction: number): Promise<[number, number]> {
  const box = (await slider.boundingBox())!;
  return [box.x + 7 + (box.width - 14) * fraction, box.y + box.height / 2];
}

for (const engine of ["babylon", "three"] as const) {
  test(`[${engine}] the controls drive a replay in the scene`, async ({ page }) => {
    test.setTimeout(90_000);
    await bootEngine(page, engine);
    const { width, height } = page.viewportSize()!;
    const home = await view(page);

    // A short visit: stand still, look around, wait, then click the box in the middle.
    await page.waitForTimeout(2000);
    await page.mouse.move(width * 0.55, height * 0.7);
    await page.mouse.down();
    await page.mouse.move(width * 0.55 + 150, height * 0.7 + 30, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(2000);
    await page.mouse.click(width * 0.5, height * 0.5);
    await page.waitForTimeout(500);
    const before = await view(page);
    expect(distance(before, home)).toBeGreaterThan(0.5);

    await openControls(page);
    await page.locator("#replayCurrentButton").click();
    const { group, slider, time, button, speed, marks } = controlsOf(page);
    await expect(button("Pause")).toBeVisible();
    await expect(marks("interaction")).toHaveAttribute("d", /^M\d/);
    await expect(marks("custom")).toHaveAttribute("d", /^M\d/);
    await page.locator("#panelToggle").click(); // out of the way
    await button("Pause").click();
    await expect(button("Play")).toBeVisible();

    // Dragging the thumb moves the scene's camera to what the visitor saw.
    await page.mouse.move(...(await pointAt(slider, 0.5)));
    await page.mouse.down();
    await page.mouse.move(...(await pointAt(slider, 0.1)), { steps: 5 });
    await expect(time).toHaveText(/^0:00 /);
    await expect.poll(async () => distance(await view(page), home)).toBeLessThan(0.1);
    // It ends where the button goes up, which may be above the scene. Then the thumb stays.
    const [end] = await pointAt(slider, 1);
    await page.mouse.move(end + 40, height * 0.4, { steps: 5 });
    await page.mouse.up();
    await page.mouse.move(width * 0.5, height * 0.4, { steps: 3 });
    await expect(slider).toHaveAttribute("aria-valuetext", /^(\d+) seconds? of \1 seconds?$/);

    await button("Play again").click();
    await speed.selectOption("4");
    await expect(button("Play again")).toBeVisible();
    await expect(speed).toHaveValue("4");
    expect(distance(await view(page), before)).toBeLessThan(0.1);
    await expect(page.locator("#status")).toContainText("Replay complete");

    // The session keeps the camera until it is closed.
    await button("Close replay").click();
    await expect(group).toBeHidden();
    await expect(page.locator("#renderCanvas")).not.toHaveAttribute("data-replay");
    expect(distance(await view(page), before)).toBeLessThan(1e-3);
    expect(
      await page
        .locator("uptimizr-replay-controls")
        .evaluate((el) => (el as Controls.ReplayControlsElement).session),
    ).toBeNull();
  });
}

test("LIVE shows whether a replay follows the visitor, and returns to them", async ({
  page,
  request,
}) => {
  const sessionId = `controls-live-${Date.now()}`;
  const started = Date.now() - 20_000;
  /** Stores one event per second, as if sent by a visitor. */
  const send = async (from: number, to: number, last: object = {}): Promise<void> => {
    const events = Array.from({ length: to - from + 1 }, (_, i) => ({
      type: "camera_sample",
      projectId: PROJECT_ID,
      sessionId,
      ts: started + (from + i) * 1000,
      sdkVersion: "1.0.0",
      position: [Math.sin(i / 5) * 9, 4, Math.cos(i / 5) * 9],
      direction: [-Math.sin(i / 5), -0.4, -Math.cos(i / 5)],
    }));
    Object.assign(events.at(-1)!, last);
    const res = await request.post(`${COLLECTOR_URL}/api/v1/collect`, {
      headers: { "x-api-key": API_KEY },
      data: { schemaVersion: "1.0", events, sentAt: Date.now() },
    });
    expect(res.ok(), await res.text()).toBe(true);
  };
  await send(0, 20);
  await page.goto(`/?engine=babylon&e2e=1&follow=${sessionId}`);
  const { time, button, slider, speed, marks } = controlsOf(page);
  await expect(button("Live, following")).toBeVisible();
  await expect(speed).toBeDisabled();

  // Steps back: it plays on, but no longer follows.
  await slider.focus();
  await page.keyboard.press("Home");
  await expect(button("Go live")).toBeVisible();
  await expect(speed).toBeEnabled();
  expect(await elapsed(time)).toBeLessThan(10);

  // What arrives grows the timeline and is marked.
  await expect(time).toHaveText(/ \/ 0:20$/);
  await send(21, 30, { type: "custom", name: "bought", position: undefined, direction: undefined });
  await expect(time).toHaveText(/ \/ 0:30$/);
  await expect(marks("custom")).toHaveAttribute("d", /^M1000 /);

  await button("Go live").click();
  await expect(button("Live, following")).toBeVisible();
  await expect.poll(() => elapsed(time)).toBeGreaterThanOrEqual(25);

  const bye = { type: "session_end", durationMs: 31_000, reason: "manual" };
  await send(31, 31, { ...bye, position: undefined, direction: undefined });
  await expect(button("Play again")).toBeVisible({ timeout: 15_000 });
  await expect(button(/live/i)).toHaveCount(0);
});

test.describe("on a page with a strict policy", () => {
  /** The controls over a player with `minutes` of events, on a page that allows no inline styles. */
  async function openPage(page: Page, minutes: number): Promise<void> {
    const url = `${PLAYGROUND_URL}/replay-controls-page`;
    await page.route(url, (route) =>
      route.fulfill({
        contentType: "text/html",
        headers: {
          "content-security-policy":
            "default-src 'none'; script-src 'self'; connect-src 'self' ws:; require-trusted-types-for 'script'",
        },
        body: "<!doctype html><title>Controls</title><uptimizr-replay-controls></uptimizr-replay-controls>",
      }),
    );
    await page.goto(url);
    await page.evaluate(async (count) => {
      const load = (path: string): Promise<unknown> => import(/* @vite-ignore */ path);
      const { ReplayPlayer } = (await load("/@id/@uptimizr/replay")) as typeof Replay;
      const { defineReplayControls } = (await load(
        "/@id/@uptimizr/replay/controls",
      )) as typeof Controls;
      const events = Array.from({ length: count }, (_, i) => ({
        type: i % 20 === 0 ? "custom" : "camera_sample",
        ts: 1000 + i * 100,
        name: "step",
      }));
      const keys: string[] = [];
      for (const type of ["keydown", "pointerdown", "wheel"]) {
        window.addEventListener(type, () => keys.push(type));
      }
      const driver = { apply() {}, reset() {} };
      const player = new ReplayPlayer(events as never, driver);
      const controls = document.querySelector("uptimizr-replay-controls")!;
      controls.session = player; // before the element is defined
      defineReplayControls();
      Object.assign(window, { player, leaked: keys });
    }, minutes * 600);
  }

  test("has its styles, works with the keyboard alone, and keeps its keys", async ({ page }) => {
    const refused: string[] = [];
    page.on("console", (message) => {
      if (/Content Security Policy|TrustedHTML/i.test(message.text())) refused.push(message.text());
    });
    await openPage(page, 2);
    const { group, slider, button, time, speed } = controlsOf(page);
    await expect(group).toHaveCSS("display", "flex");
    expect(refused).toEqual([]);

    for (const control of [button("Play"), slider, speed, button("Close replay")]) {
      await page.keyboard.press("Tab");
      await expect(control).toBeFocused();
    }
    await expect(button("Close replay")).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(time).toHaveText("0:10 / 1:59");
    await expect(slider).toHaveAttribute("aria-valuetext", "10 seconds of 1 minute 59 seconds");
    await page.keyboard.press("Space");
    await expect(button("Pause")).toBeVisible();
    await group.click({ position: { x: 3, y: 3 } });
    await page.mouse.wheel(0, 10);
    const leaked = await page.evaluate(() => (window as unknown as { leaked: string[] }).leaked);
    expect(leaked.filter((type) => type !== "keydown")).toEqual([]);
    expect(leaked.length).toBeLessThanOrEqual(1); // the first Tab, pressed outside of it
  });

  test("stays small and in view with a long session at a narrow width", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 400 });
    await openPage(page, 120);
    const { group, slider, button, time } = controlsOf(page);
    const nodes = await page
      .locator("uptimizr-replay-controls")
      .evaluate((el) => el.shadowRoot!.querySelectorAll("*").length);
    expect(nodes).toBeLessThan(60);
    for (const part of [button("Play"), slider, time, button("Close replay")]) {
      const box = (await part.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
    }
    expect((await group.boundingBox())!.height).toBeLessThan(100);

    // The marks have a legend: what is under the pointer.
    await page.mouse.move(...(await pointAt(slider, 0.5)));
    await expect(group.getByText("Custom event")).toBeVisible();
    await expect(group.getByText("59:59", { exact: true })).toBeVisible();
  });
});
