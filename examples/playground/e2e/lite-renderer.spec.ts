import { fileURLToPath } from "node:url";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import {
  COLLECTOR_URL,
  DASHBOARD_URL,
  RENDERER_API_KEY,
  RENDERER_PROJECT_ID,
} from "./constants.js";

/**
 * The 3D panels render on Babylon Lite (WebGPU) and fall back to Babylon core (WebGL)
 * only when Lite can't start (ADR 0056). This spec runs in the `chromium-webgpu`
 * Playwright project, which CI runs on Windows (ADR 0057): headless Chromium on Linux
 * loses the WebGPU device on the first frame presented to a canvas.
 *
 * It drives the panels on the Lite backend through the real dashboard against an
 * isolated collector project, so its seeded events never shift the totals other specs
 * assert. It checks which backend drew each panel (the canvas's `data-renderer`) and
 * that the panels stay usable through rebuilds, gate changes and the zoom controls. It
 * doesn't assert pixels: a software adapter's output varies across machines.
 */

const PANEL = "Guardian boundary heatmap (3D)";

/**
 * Seed the renderer project in one POST: boundary approaches (the boundary heatmap),
 * and camera samples each followed by a click on a mesh (the click rays, and the click
 * layer of the gaze-vs-click divergence panel). Then wait until both have binned.
 */
async function seedVoxels(request: APIRequestContext): Promise<void> {
  const now = Date.now();
  const base = {
    projectId: RENDERER_PROJECT_ID,
    sdkVersion: "0.0.0-e2e",
    sceneId: "arena",
    sessionId: "lite-renderer",
  };
  const approach = (ts: number, position: [number, number, number]) => ({
    ...base,
    type: "xr_boundary_proximity" as const,
    ts,
    position,
    durationMs: 900,
  });
  const look = (ts: number, position: [number, number, number]) => ({
    ...base,
    type: "camera_sample" as const,
    ts,
    position,
    direction: [0, 0, 1],
  });
  const click = (ts: number, hitPoint: [number, number, number], hitMesh: string) => ({
    ...base,
    type: "pointer_click" as const,
    ts,
    hitPoint,
    hitMesh,
  });
  const res = await request.post(`${COLLECTOR_URL}/api/v1/collect`, {
    data: {
      events: [
        approach(now - 9_000, [2.3, 0.4, 3.1]),
        approach(now - 8_500, [2.6, 0.2, 3.4]),
        approach(now - 8_000, [-4.2, 1.1, 0.5]),
        look(now - 7_000, [0, 1.6, -4]),
        click(now - 6_900, [1.2, 0.8, 2.5], "crate"),
        click(now - 6_800, [1.4, 0.9, 2.6], "crate"),
        look(now - 5_000, [3, 1.6, -3]),
        click(now - 4_900, [-1.5, 1.1, 3.2], "lamp"),
      ],
    },
  });
  expect(res.ok(), `seeding should succeed (got ${res.status()}: ${await res.text()})`).toBe(true);

  await expect
    .poll(
      async () => {
        const stats = await request.get(
          `${COLLECTOR_URL}/api/v1/heatmaps/boundary/stats?cellSize=1`,
          { headers: { "x-api-key": RENDERER_API_KEY } },
        );
        if (!stats.ok()) return 0;
        return Number(((await stats.json()) as { hits: number }).hits);
      },
      { timeout: 20_000 },
    )
    .toBeGreaterThanOrEqual(3);
  await expect
    .poll(
      async () => {
        const rays = await request.get(`${COLLECTOR_URL}/api/v1/heatmaps/click-rays?cellSize=1`, {
          headers: { "x-api-key": RENDERER_API_KEY },
        });
        return rays.ok() ? ((await rays.json()) as unknown[]).length : 0;
      },
      { timeout: 20_000 },
    )
    .toBeGreaterThan(0);
}

/** Open the dashboard on the renderer project. */
async function openDashboard(page: Page): Promise<void> {
  await page.goto(DASHBOARD_URL);
  await page.getByPlaceholder("http://localhost:4318").fill(COLLECTOR_URL);
  await page.getByPlaceholder("utk_…").fill(RENDERER_API_KEY);
  await page.getByRole("button", { name: /load/i }).click();
}

/** The dashboard panel titled `title`, scrolled into view. */
async function findPanel(page: Page, title: string) {
  const panel = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: title }) })
    .last();
  await expect(panel.getByRole("heading", { name: title })).toBeVisible({ timeout: 20_000 });
  await panel.scrollIntoViewIfNeeded();
  return panel;
}

/** Open the dashboard on the renderer project and return the world heatmap panel. */
async function openPanel(page: Page) {
  await openDashboard(page);
  return findPanel(page, PANEL);
}

/** Console warnings and page errors that mention the renderer or the GPU. */
function collectRendererProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() !== "warning" && msg.type() !== "error") return;
    const text = msg.text();
    // Chromium's own WebGL driver diagnostics on the core fallback ("GL Driver
    // Message: GPU stall due to ReadPixels", or "[.WebGL-…] GL_INVALID_OPERATION:
    // glBlitFramebuffer: Blit feedback loop" from a software adapter's compositing)
    // come from the browser's GL layer, not from the renderer. Lite never uses WebGL.
    if (/GL Driver Message|^\[\.WebGL-/.test(text)) return;
    if (/babylon|webgpu|webgl|uptimizr|lite/i.test(text)) problems.push(`${msg.type()}: ${text}`);
  });
  return problems;
}

test.beforeEach(async ({ request }) => {
  await seedVoxels(request);
});

test("the world heatmap renders on Babylon Lite and stays usable", async ({ page }) => {
  const problems = collectRendererProblems(page);
  const panel = await openPanel(page);

  const canvas = panel.locator("canvas");
  await expect(canvas).toHaveAttribute("data-renderer", "lite", { timeout: 20_000 });
  await expect(panel.getByRole("button", { name: "Zoom in" })).toBeVisible();

  // Switching the marker shape rebuilds the scene on the same canvas. The old
  // engine must be disposed before the new one starts (two engines on one canvas
  // share its GPU context), and the rebuild must land on Lite again.
  await panel.getByRole("button", { name: "Cubes" }).click();
  await expect(panel.getByRole("button", { name: "Cubes" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(panel.getByRole("button", { name: "Zoom in" })).toBeVisible({ timeout: 20_000 });
  await expect(canvas).toHaveAttribute("data-renderer", "lite");

  // The camera controls run through the Lite panel host.
  await panel.getByRole("button", { name: "Zoom in" }).click();
  await panel.getByRole("button", { name: "Zoom out" }).click();
  await panel.getByRole("button", { name: "Reset camera focus to center" }).click();
  await canvas.dblclick();

  expect(problems).toEqual([]);
});

test("an empty world heatmap renders on Babylon Lite", async ({ page, request }) => {
  // A heatmap panel with scene proxies but no voxels still builds its scene, to show
  // the proxy backdrop: every heatmap on a fresh project with a registered scene.
  // The renderer project records no errors, so once its scene is registered the
  // error heatmap is that panel. Emptying a marker that never had instances used to
  // throw and push the panel onto core.
  const res = await request.put(`${COLLECTOR_URL}/api/v1/scenes/arena/representation`, {
    headers: { "x-api-key": RENDERER_API_KEY },
    data: {
      proxy: {
        version: 1,
        sceneId: "arena",
        kind: "aabb",
        bounds: [-5, 0, -5, 5, 2, 5],
        upAxis: "y",
        unitScale: 1,
        meshes: [{ name: "crate", aabb: [1, 0, 2, 2, 1, 3] }],
        meshCount: 1,
        contentHash: "lite-renderer-arena",
        capturedAt: Date.now(),
        sdkVersion: "0.0.0-e2e",
      },
    },
  });
  expect(res.ok(), `registering the scene should succeed (got ${res.status()})`).toBe(true);

  const problems = collectRendererProblems(page);
  await openDashboard(page);

  const panel = await findPanel(page, "Error heatmap (3D)");
  const canvas = panel.locator("canvas");
  await expect(canvas).toHaveAttribute("data-renderer", "lite", { timeout: 20_000 });
  await expect(panel.getByRole("button", { name: "Zoom in" })).toBeVisible();

  expect(problems).toEqual([]);
});

test("the world heatmap falls back to Babylon core when Lite can't start", async ({ page }) => {
  // Force the Lite backend, then take WebGPU away: Lite's engine fails to start,
  // and the panel must rebuild on a fresh canvas with the WebGL fallback.
  await page.addInitScript(() => {
    (globalThis as { __UPTIMIZR_RENDERER__?: string }).__UPTIMIZR_RENDERER__ = "lite";
    const gpu = (navigator as { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
    if (gpu) gpu.requestAdapter = async () => null;
  });
  const warnings: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "warning") warnings.push(msg.text());
  });

  const panel = await openPanel(page);
  await expect(panel.locator("canvas")).toHaveAttribute("data-renderer", "core", {
    timeout: 20_000,
  });
  await expect(panel.getByRole("button", { name: "Zoom in" })).toBeVisible();
  expect(warnings.some((w) => w.includes("Babylon Lite failed to start"))).toBe(true);

  // A structural rebuild on core must get a live WebGL context: each core engine
  // releases its context on dispose, so reusing the old canvas would draw nothing.
  await panel.getByRole("button", { name: "Cubes" }).click();
  await expect(panel.getByRole("button", { name: "Zoom in" })).toBeVisible({ timeout: 20_000 });
  const canvas = panel.locator('canvas[data-renderer="core"]');
  await expect(canvas).toBeAttached();
  const lost = await canvas.evaluate((c: HTMLCanvasElement) => {
    const gl = c.getContext("webgl2") ?? c.getContext("webgl");
    return gl ? gl.isContextLost() : null;
  });
  expect(lost).toBe(false);
});

test("the click rays and divergence panels render on Babylon Lite", async ({ page }) => {
  const problems = collectRendererProblems(page);
  await openDashboard(page);

  const rays = await findPanel(page, "Click rays (3D)");
  await expect(rays.locator("canvas")).toHaveAttribute("data-renderer", "lite", {
    timeout: 20_000,
  });
  // Gate to one viewpoint, then draw a mesh rose: each repaints the Lite scene in place.
  const viewpoint = rays.getByLabel("Viewpoint");
  await viewpoint.selectOption({ index: 1 });
  const rose = rays.getByLabel("Mesh rose");
  await rose.selectOption({ index: 1 });
  await rays.getByRole("button", { name: "Zoom in" }).click();
  await rays.getByRole("button", { name: "Reset camera focus to center" }).click();
  await expect(rays.locator("canvas")).toHaveAttribute("data-renderer", "lite");

  const divergence = await findPanel(page, "Gaze vs. click divergence");
  await expect(divergence.locator("canvas")).toHaveAttribute("data-renderer", "lite", {
    timeout: 20_000,
  });
  for (const mode of ["Clicks", "Divergence", "Overlay"]) {
    await divergence.getByRole("button", { name: mode, exact: true }).click();
  }
  await expect(divergence.locator("canvas")).toHaveAttribute("data-renderer", "lite");

  expect(problems).toEqual([]);
});

test("the view-direction dome renders on Babylon Lite in both modes", async ({ page }) => {
  const problems = collectRendererProblems(page);
  await openDashboard(page);

  const dome = await findPanel(page, "View-direction dome (3D)");
  const canvas = dome.locator("canvas");
  await expect(canvas).toHaveAttribute("data-renderer", "lite", { timeout: 20_000 });
  // Skydome uploads a heat texture; markers draw thin instances. Both repaint in place.
  await dome.getByRole("button", { name: "Skydome", exact: true }).click();
  await dome.getByRole("button", { name: "Markers", exact: true }).click();
  await dome.getByRole("button", { name: "Zoom out" }).click();
  await expect(canvas).toHaveAttribute("data-renderer", "lite");

  expect(problems).toEqual([]);
});

test("the flow Sankey renders on Babylon Lite", async ({ page }) => {
  const problems = collectRendererProblems(page);
  await openDashboard(page);

  const flow = await findPanel(page, "Flow Sankey (3D)");
  // The 3D view's canvas (the two-stage view adds a 2D minimap canvas).
  const canvas = flow.locator("canvas.aspect-video");
  await expect(canvas).toHaveAttribute("data-renderer", "lite", { timeout: 20_000 });
  await flow.getByRole("button", { name: "Zoom in" }).click();
  await flow.getByRole("button", { name: "Reset camera focus to center" }).click();
  // The two-stage view is a structural switch: the scene rebuilds on the same canvas.
  await flow.getByRole("button", { name: "Two-stage", exact: true }).click();
  await expect(flow.getByRole("button", { name: "Zoom in" })).toBeVisible({ timeout: 20_000 });
  await expect(canvas).toHaveAttribute("data-renderer", "lite");

  expect(problems).toEqual([]);
});

const FOX_GLB = new URL("../public/models/Fox.glb", import.meta.url);

/**
 * Seed one replayable session of its own (camera samples, a tracked actor, clicks
 * and a pick), so the replay's duration and click count don't depend on how many
 * times the shared session above was reseeded.
 */
async function seedReplaySession(request: APIRequestContext, sessionId: string): Promise<void> {
  const now = Date.now();
  const base = {
    projectId: RENDERER_PROJECT_ID,
    sdkVersion: "0.0.0-e2e",
    sceneId: "arena",
    sessionId,
  };
  const events = [
    {
      type: "camera_sample",
      ts: now - 4_000,
      position: [0, 1.6, -4],
      direction: [0, 0, 1],
      fov: 1,
    },
    {
      type: "node_transform",
      ts: now - 3_900,
      nodeId: "npc",
      position: [2, 0, 1],
      rotation: [0, 0, 0, 1],
    },
    { type: "pointer_click", ts: now - 3_500, hitPoint: [1.2, 0.8, 2.5], hitMesh: "crate" },
    { type: "camera_sample", ts: now - 2_500, position: [3, 1.6, -3], direction: [-0.5, 0, 1] },
    {
      type: "node_transform",
      ts: now - 2_400,
      nodeId: "npc",
      position: [2.5, 0, 1.5],
      rotation: [0, 0, 0, 1],
    },
    { type: "pointer_click", ts: now - 2_000, hitPoint: [-1.5, 1.1, 3.2], hitMesh: "lamp" },
    {
      type: "mesh_interaction",
      ts: now - 1_800,
      mesh: "lamp",
      kind: "pick",
      point: [-1.5, 1.1, 3.2],
    },
    { type: "camera_sample", ts: now - 1_000, position: [1, 1.6, -2], direction: [0, 0, 1] },
    // Ended, so the dashboard opens it as a historical replay, not a live one.
    { type: "session_end", ts: now - 900, reason: "manual" },
  ].map((e) => ({ ...base, ...e }));
  const res = await request.post(`${COLLECTOR_URL}/api/v1/collect`, { data: { events } });
  expect(res.ok(), `seeding should succeed (got ${res.status()}: ${await res.text()})`).toBe(true);
  await expect
    .poll(
      async () => {
        const got = await request.get(`${COLLECTOR_URL}/api/v1/sessions/${sessionId}/events`, {
          headers: { "x-api-key": RENDERER_API_KEY },
        });
        if (!got.ok()) return 0;
        const body = (await got.json()) as { events?: unknown[] } | unknown[];
        return (Array.isArray(body) ? body : (body.events ?? [])).length;
      },
      { timeout: 20_000 },
    )
    .toBe(events.length);
}

/** Open `sessionId` from the Sessions table and return its replay panel. */
async function openReplay(page: Page, sessionId: string) {
  await openDashboard(page);
  // The sessions table loads once it is scrolled into view (#408).
  await findPanel(page, "Sessions");
  const row = page.locator("tr", { hasText: sessionId.slice(0, 12) });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click();
  return findPanel(page, "Session replay (birdview timeline)");
}

for (const backend of ["lite", "core"] as const) {
  test(`the session replay plays on Babylon ${backend === "lite" ? "Lite" : "core"}`, async ({
    page,
    request,
  }) => {
    // Renders in software on CI, where a passing run takes up to 35 s.
    test.setTimeout(120_000);
    if (backend === "core") {
      await page.addInitScript(() => {
        (globalThis as { __UPTIMIZR_RENDERER__?: string }).__UPTIMIZR_RENDERER__ = "core";
      });
    }
    const problems = collectRendererProblems(page);
    const sessionId = `${backend[0]}r${Date.now().toString(36)}`;
    await seedReplaySession(request, sessionId);
    const panel = await openReplay(page, sessionId);

    const canvas = panel.locator("canvas[data-click-rays-shown]");
    await expect(canvas).toHaveAttribute("data-renderer", backend, { timeout: 20_000 });

    // Seek to the end: both clicks have played, as two separate pulses.
    // The canvas gets `data-renderer` just before React commits the slider's real `max`, and
    // until then it is a placeholder. The slider is enabled in or after that commit.
    const slider = panel.getByRole("slider");
    await expect(slider).toBeEnabled();
    await slider.fill((await slider.getAttribute("max")) ?? "0");
    await expect(canvas).toHaveAttribute("data-click-rays-shown", "2");
    await expect(canvas).toHaveAttribute("data-click-pulses-shown", "2");
    // The tracked actor's label floats over its marker.
    await expect(panel.getByTitle("npc")).toHaveCSS("opacity", "1");

    // Play from the start; the playhead drives the scene until it completes.
    await slider.fill("0");
    await expect(canvas).toHaveAttribute("data-click-rays-shown", "0");
    await panel.getByRole("button", { name: "Play" }).click();
    await expect(canvas).toHaveAttribute("data-click-rays-shown", "2", { timeout: 15_000 });
    await expect(panel.getByRole("button", { name: "Play" })).toBeVisible({ timeout: 15_000 });

    // Look through the recorded camera, then orbit and zoom the birdview again.
    await panel.getByRole("button", { name: "Follow camera" }).click();
    await expect(panel.getByRole("button", { name: "Zoom in" })).toBeHidden();
    await panel.getByRole("button", { name: "Birdview" }).click();
    await panel.getByRole("button", { name: "Zoom in" }).click();
    await panel.getByRole("button", { name: "Hide labels" }).click();
    await panel.getByRole("button", { name: "Show labels" }).click();

    // Load a glTF model as the backdrop, then remove it.
    await panel.locator('input[type="file"]').setInputFiles(fileURLToPath(FOX_GLB));
    await expect(panel.getByRole("status")).toHaveText(/Loaded Fox\.glb \([1-9]\d* meshes\)/, {
      timeout: 60_000,
    });
    await panel.getByRole("button", { name: "Remove model" }).click();
    await expect(panel.getByRole("button", { name: "Load model (.glb)" })).toBeVisible();
    await expect(canvas).toHaveAttribute("data-renderer", backend);

    expect(problems).toEqual([]);
  });
}
