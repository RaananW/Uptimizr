import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import type { ReplayInSceneOptions } from "../../../oss/packages/replay/dist/global.js";
import type { ReplaySession } from "../../../oss/packages/replay/dist/session.js";
import { API_KEY, COLLECTOR_URL, PLAYGROUND_URL, PROJECT_ID, RAW_API_KEY } from "./constants.js";

/**
 * The script-tag build of `@uptimizr/replay` on a page that has its own Babylon.js.
 *
 * The bundle contains a second copy of Babylon's vectors, so this is the only test in which the driver, the
 * camera and the overlay work on classes that aren't theirs. The page has no bundler: its Babylon.js comes
 * straight from the package, module by module. The session is real: it is stored in the suite's collector and
 * read back, and followed, from there.
 *
 * The page is on the playground's origin because the collector allows that one, but nothing on it comes from there.
 */

const PAGE = `${PLAYGROUND_URL}/script-tag-replay/`;
const here = dirname(fileURLToPath(import.meta.url));
const BUNDLE = resolve(here, "../../../oss/packages/replay/dist/uptimizr-replay.global.js");
const BABYLON = resolve(here, "../node_modules/@babylonjs/core");

const WIDTH = 640;
const HEIGHT = 480;
const HTML = `<!doctype html><body style="margin:0">
  <canvas id="c" style="width:${WIDTH}px;height:${HEIGHT}px;display:block"></canvas>
  <script src="bundle.js"></script>
  <script type="module">
    import { ArcRotateCamera } from "./babylon/Cameras/arcRotateCamera.js";
    import { Engine } from "./babylon/Engines/engine.js";
    import { Vector3 } from "./babylon/Maths/math.vector.js";
    import { Scene } from "./babylon/scene.js";
    const engine = new Engine(document.getElementById("c"));
    const scene = new Scene(engine);
    const camera = new ArcRotateCamera("orbit", 1, 1.2, 10, new Vector3(1, 2, 3), scene);
    camera.inertia = 0;
    camera.attachControl();
    engine.runRenderLoop(() => scene.render());
    Object.assign(window, { scene, camera });
  </script>`;

type Vec3 = [number, number, number];

interface Host {
  scene: ReplayInSceneOptions["scene"];
  camera: { position: { asArray(): Vec3 }; fov: number };
  UptimizrReplay: {
    replayInScene(options: ReplayInSceneOptions): Promise<ReplaySession>;
    createReplayControls(session: ReplaySession): HTMLElement;
  };
  replay: ReplaySession;
  statuses: string[];
  completed: number;
  /** Centers of the circles the overlay has drawn. */
  circles: [number, number][];
}

async function open(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route(`${PAGE}**`, (route) => {
    const path = new URL(route.request().url()).pathname.slice(new URL(PAGE).pathname.length);
    if (path === "") return route.fulfill({ body: HTML, contentType: "text/html" });
    const file = path === "bundle.js" ? BUNDLE : path.replace(/^babylon/, BABYLON);
    return route.fulfill({ body: readFileSync(file), contentType: "text/javascript" });
  });
  await page.addInitScript(() => {
    const host = window as unknown as Host;
    Object.assign(host, { statuses: [], completed: 0, circles: [] });
    const { arc } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.arc = function (...args) {
      host.circles.push([Math.round(args[0]), Math.round(args[1])]);
      arc.apply(this, args);
    };
  });
  // A page that is answered by a route counts as one from the internet.
  await page.context().grantPermissions(["local-network-access"]);
  await page.goto(PAGE);
  await page.waitForFunction(() => "camera" in window);
  return errors;
}

/** Start a replay in the page, with everything it can draw on. */
const start = (page: Page, options: object): Promise<void> =>
  page.evaluate(async (given) => {
    const host = window as unknown as Host;
    const { token, ...rest } = given as { token?: string } & Omit<ReplayInSceneOptions, "scene">;
    host.replay = await host.UptimizrReplay.replayInScene({
      scene: host.scene,
      overlay: { cursor: true, clicks: { durationMs: 60_000 } },
      onStatus: (status) => host.statuses.push(status),
      onComplete: () => (host.completed += 1),
      ...(token && { getToken: async () => token }),
      ...rest,
    } as ReplayInSceneOptions);
  }, options);

const read = <K extends keyof Host>(page: Page, key: K): Promise<Host[K]> =>
  page.evaluate((name) => (window as unknown as Host)[name as K], key);
const eye = (page: Page): Promise<Vec3> =>
  page.evaluate(() => (window as unknown as Host).camera.position.asArray());

const near = (values: readonly number[], digits = 3): Vec3 =>
  values.map((v) => expect.closeTo(v, digits) as unknown as number) as Vec3;

/** Whether a drag on the canvas moves the camera. */
async function dragMoves(page: Page): Promise<boolean> {
  const before = await eye(page);
  await page.mouse.move(200, 200);
  await page.mouse.down();
  await page.mouse.move(300, 230, { steps: 4 });
  await page.mouse.up();
  await page.evaluate(async () => {
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
  });
  const after = await eye(page);
  return after.some((v, i) => Math.abs(v - before[i]!) > 0.1);
}

const FOV = 0.8;
const HIT: Vec3 = [2, 1, 0];
/** Where a visitor at [0, 0, -10] who looks at the origin sees `HIT`. */
const HIT_ON_CANVAS = (() => {
  const focal = HEIGHT / 2 / Math.tan(FOV / 2);
  return [WIDTH / 2 + (HIT[0] / 10) * focal, HEIGHT / 2 - (HIT[1] / 10) * focal];
})();

function makeSession() {
  const sessionId = `script-tag-${randomUUID()}`;
  const begin = Date.now() - 10_000;
  const event = (at: number, type: string, fields: object) => ({
    type,
    projectId: PROJECT_ID,
    sessionId,
    sceneId: "script-tag-replay",
    ts: begin + at,
    sdkVersion: "0.0.0",
    ...fields,
  });
  const view = (at: number, position: Vec3) =>
    event(at, "camera_sample", {
      position,
      direction: position.map((v) => -v / Math.hypot(...position)),
      target: [0, 0, 0],
      fov: FOV,
      aspect: WIDTH / HEIGHT,
    });
  const send = async (request: APIRequestContext, ...events: object[]): Promise<void> => {
    const res = await request.post(`${COLLECTOR_URL}/api/v1/collect`, { data: { events } });
    expect(res.ok(), await res.text()).toBe(true);
  };
  return { sessionId, event, view, send };
}

test("replays a session with the overlay, and leaves the page usable", async ({
  page,
  request,
}) => {
  const { sessionId, event, view, send } = makeSession();
  await send(
    request,
    view(0, [0, 0, -10]),
    event(100, "pointer_click", { screen: [0.25, 0.5], hitPoint: HIT, button: 0 }),
    event(60_000, "custom", { name: "last" }),
  );

  const errors = await open(page);
  const before = await eye(page);
  expect(await dragMoves(page)).toBe(true);
  const own = await eye(page);
  await start(page, { endpoint: COLLECTOR_URL, apiKey: API_KEY, sessionId });

  await expect.poll(() => eye(page)).toEqual(near([0, 0, -10]));
  // The cursor is where it was on the screen, and the click on the point that it hit.
  for (const point of [[WIDTH / 4, HEIGHT / 2], HIT_ON_CANVAS]) {
    await expect.poll(() => read(page, "circles")).toContainEqual(near(point, -0.5));
  }
  expect(await dragMoves(page)).toBe(false);

  // Nobody has to call dispose() to use the page again.
  await page.evaluate(() => (window as unknown as Host).replay.seek(59_900));
  await expect.poll(() => read(page, "completed")).toBe(1);
  expect(await eye(page)).toEqual(near([0, 0, -10]));
  expect(await dragMoves(page)).toBe(true);

  await page.evaluate(() => {
    const { UptimizrReplay, replay } = window as unknown as Host;
    document.body.append(UptimizrReplay.createReplayControls(replay));
  });
  await page.getByRole("button", { name: "Close replay" }).click();
  expect(await eye(page)).toEqual(near(own));
  expect(own).not.toEqual(near(before));
  expect(await dragMoves(page)).toBe(true);
  await expect(page.locator("canvas")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("follows a live session with a token for it", async ({ page, request }) => {
  const { sessionId, event, view, send } = makeSession();
  await send(request, view(0, [0, 0, -10]));
  const minted = await request.post(`${COLLECTOR_URL}/api/v1/live/token`, {
    headers: { "x-api-key": RAW_API_KEY },
    data: { sessionId },
  });
  const { token } = (await minted.json()) as { token: string };

  const errors = await open(page);
  await start(page, { endpoint: COLLECTOR_URL, token, sessionId, live: "auto", liveDelayMs: 300 });
  await expect.poll(() => read(page, "statuses")).toEqual(["connecting", "open"]);
  await expect.poll(() => eye(page)).toEqual(near([0, 0, -10]));

  await send(
    request,
    view(1000, [0, 6, -8]),
    event(1100, "pointer_move", { screen: [0.75, 0.25] }),
  );
  await expect.poll(() => eye(page)).toEqual(near([0, 6, -8]));
  await expect
    .poll(() => read(page, "circles"))
    .toContainEqual(near([WIDTH * 0.75, HEIGHT / 4], -0.5));
  expect(await dragMoves(page)).toBe(false);

  await send(request, event(1500, "session_end", { durationMs: 1500, reason: "manual" }));
  await expect.poll(() => read(page, "completed")).toBe(1);
  expect(await dragMoves(page)).toBe(true);
  await expect.poll(() => read(page, "statuses")).toEqual(["connecting", "open", "ended"]);
  expect(errors).toEqual([]);
});
