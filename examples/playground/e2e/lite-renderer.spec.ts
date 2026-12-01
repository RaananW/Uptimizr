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
 * Playwright project, whose Chromium exposes a software (SwiftShader) WebGPU adapter.
 *
 * It drives the world heatmap panel, the first panel on the Lite backend, through the
 * real dashboard against an isolated collector project, so its seeded events never
 * shift the totals other specs assert. It checks which backend drew the panel (the
 * canvas's `data-renderer`) and that the panel stays usable through a rebuild and the
 * zoom controls. It doesn't assert pixels: headless Chromium on Linux exposes the
 * adapter but never composites a WebGPU canvas, so screenshots there come out blank.
 */

const PANEL = "Guardian boundary heatmap (3D)";

/** Seed a few boundary approaches into the renderer project, then wait until they bin. */
async function seedVoxels(request: APIRequestContext): Promise<void> {
  const now = Date.now();
  const approach = (ts: number, position: [number, number, number]) => ({
    type: "xr_boundary_proximity" as const,
    projectId: RENDERER_PROJECT_ID,
    sdkVersion: "0.0.0-e2e",
    sceneId: "arena",
    sessionId: "lite-renderer",
    ts,
    position,
    durationMs: 900,
  });
  const res = await request.post(`${COLLECTOR_URL}/api/v1/collect`, {
    data: {
      events: [
        approach(now - 6_000, [2.3, 0.4, 3.1]),
        approach(now - 4_000, [2.6, 0.2, 3.4]),
        approach(now - 2_000, [-4.2, 1.1, 0.5]),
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
}

/** Open the dashboard on the renderer project and return the world heatmap panel. */
async function openPanel(page: Page) {
  await page.goto(DASHBOARD_URL);
  await page.getByPlaceholder("http://localhost:4318").fill(COLLECTOR_URL);
  await page.getByPlaceholder("utk_…").fill(RENDERER_API_KEY);
  await page.getByRole("button", { name: /load/i }).click();
  const panel = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: PANEL }) })
    .last();
  await expect(panel.getByRole("heading", { name: PANEL })).toBeVisible({ timeout: 20_000 });
  await panel.scrollIntoViewIfNeeded();
  return panel;
}

/** Console warnings and page errors that mention the renderer or the GPU. */
function collectRendererProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() !== "warning" && msg.type() !== "error") return;
    const text = msg.text();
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
});
