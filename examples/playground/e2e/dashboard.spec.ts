import { expect, test } from "@playwright/test";

import { API_KEY, COLLECTOR_URL, DASHBOARD_URL } from "./constants.js";
import {
  bootEngine,
  driveInteractions,
  enableAllCapture,
  loseAndRestoreContext,
  waitForEventTypes,
} from "./helpers/capture.js";

/**
 * Full-stack dashboard spec: drive the Babylon connector to produce a rich,
 * real session (capture → collector → DuckDB), then open the Next.js dashboard
 * pointed at the same collector and assert the captured analytics actually render
 * — the panels, the input-source breakdown, perf, and the session drill-down.
 */
const DASHBOARD_REQUIRED = [
  "session_start",
  "frame_perf",
  "camera_sample",
  "pointer_click",
  "mesh_interaction",
  "custom",
  "scene_change",
] as const;

test("dashboard renders captured events end to end", async ({ page, request }) => {
  // 1) Produce a real session through the playground.
  await enableAllCapture(page, "babylon");
  const sessionId = await bootEngine(page, "babylon");
  await driveInteractions(page, { keyboard: true });
  await loseAndRestoreContext(page);
  await waitForEventTypes(request, sessionId, DASHBOARD_REQUIRED);

  // 2) Open the dashboard and connect to the collector.
  await page.goto(DASHBOARD_URL);
  await page.getByPlaceholder("http://localhost:4318").fill(COLLECTOR_URL);
  await page.getByPlaceholder("utk_…").fill(API_KEY);
  await page.getByRole("button", { name: /load/i }).click();

  // 3) The core panels render the captured data.
  // Each panel loads once it is scrolled into view (#408).
  await expect(page.getByText("Top meshes")).toBeVisible({ timeout: 20_000 });
  await page.getByText("Top meshes").scrollIntoViewIfNeeded();
  // A box mesh was picked, so the top-meshes panel lists one.
  await expect(page.getByText(/box-\d/).first()).toBeVisible();

  // The input-source breakdown (ADR 0011) surfaces the mouse interactions.
  const inputSources = page.locator("section", { hasText: "Input sources" }).first();
  await expect(inputSources).toBeVisible();
  await inputSources.scrollIntoViewIfNeeded();
  await expect(inputSources.getByText("Mouse")).toBeVisible();

  // Rendering-performance panel reflects frame_perf samples.
  await expect(page.getByRole("heading", { name: "Rendering performance" })).toBeVisible();

  // FPS-by-device panel surfaces the coarse browser/OS the collector derived from
  // the request User-Agent at ingestion (#11, ADR 0041). The Playwright runner is
  // Desktop Chrome, so the derived browser family is "Chrome".
  const byDevice = page.locator("section", { hasText: "FPS by device" }).first();
  await byDevice.scrollIntoViewIfNeeded();
  await expect(byDevice.getByRole("columnheader", { name: "Browser" })).toBeVisible();
  await expect(byDevice.getByRole("columnheader", { name: "OS" })).toBeVisible();
  await expect(byDevice.getByRole("cell", { name: "Chrome", exact: true }).first()).toBeVisible();

  // Backtracking-hotspots leaderboard (#153) is derived from the camera_sample
  // position stream, so the driven session populates it. Assert the panel renders
  // real data (a per-scene row with a ratio + entry count), not its empty state.
  const backtrack = page.locator("section", { hasText: "Backtracking hotspots" }).first();
  await backtrack.scrollIntoViewIfNeeded();
  await expect(backtrack.getByRole("heading", { name: "Backtracking hotspots" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(backtrack.getByText(/entries/).first()).toBeVisible();

  // 4) The session appears in the sessions table; opening it loads the drill-down.
  await page.getByRole("heading", { name: "Sessions", exact: true }).scrollIntoViewIfNeeded();
  const shortId = sessionId.slice(0, 12);
  const sessionCell = page.getByText(shortId, { exact: true }).first();
  await expect(sessionCell).toBeVisible();
  await sessionCell.click();
  // The drill-down header shows the full session id. The session inspector prints
  // it again once its fetch lands, so `first()` pins the header, which precedes it.
  await expect(page.getByText(sessionId, { exact: true }).first()).toBeVisible();
});

/**
 * Blind-spot / never-noticed mesh report (#143). Drives a real session with
 * object-dwell (`mesh_visibility`) capture on and a single centered mesh pick,
 * so most of the scene renders on-screen but only one box is ever engaged. The
 * Blind spots panel — the inverse of the mesh leaderboard — must surface the
 * rendered-but-untouched geometry (the always-visible `ground`, never pickable)
 * and flag it as "never engaged" via the full browser → SDK → collector →
 * dashboard round trip.
 */
test("blind-spots panel surfaces rendered-but-never-noticed meshes", async ({ page, request }) => {
  await enableAllCapture(page, "babylon");
  const sessionId = await bootEngine(page, "babylon");
  // A single centered pick engages one box; the ground + other boxes stay
  // visible-but-untouched. driveInteractions clicks the center mesh exactly once.
  await driveInteractions(page, { keyboard: true });
  // mesh_visibility flushes on a 5s window, so allow a generous poll for the
  // first object-dwell summary to reach the collector alongside the pick.
  await waitForEventTypes(request, sessionId, ["mesh_visibility", "mesh_interaction"], 30_000);

  await page.goto(DASHBOARD_URL);
  await page.getByPlaceholder("http://localhost:4318").fill(COLLECTOR_URL);
  await page.getByPlaceholder("utk_…").fill(API_KEY);
  await page.getByRole("button", { name: /load/i }).click();

  // The Blind spots section renders against the captured object-dwell data.
  const blindSpots = page.locator("section", { hasText: "Blind spots" }).first();
  await blindSpots.scrollIntoViewIfNeeded();
  await expect(blindSpots.getByRole("heading", { name: "Blind spots" })).toBeVisible({
    timeout: 20_000,
  });
  // The ground is always on-screen but is not pickable, so it is a canonical
  // blind spot: high visibility, zero engagement.
  await expect(blindSpots.getByText("ground", { exact: true })).toBeVisible();
  // At least one entry is flagged as never engaged (no interaction + no hover).
  await expect(blindSpots.getByText("never engaged").first()).toBeVisible();
});

/**
 * Smoke-level coverage for the 3D-panel controls shipped in #119–#123: the
 * view-direction dome's Markers/Skydome toggle and the Flow Sankey camera-mode /
 * two-stage toggles. We don't assert the WebGL canvas pixels (3D output isn't
 * meaningfully assertable, and the standpoint/hover behaviours are unit-tested);
 * we verify the controls render against real captured data and that toggling
 * them rebuilds the scene without tearing down the panel — i.e. no crash-on-toggle
 * regression. Hover tooltips are deliberately not driven here: pixel-precise
 * picking over a 3D canvas is flaky, so `attachMeshHover` is unit-tested instead.
 */
test("3D panel controls render and toggle without errors", async ({ page, request }) => {
  // Produce a session with clicks + camera samples so the flow + dome panels populate.
  await enableAllCapture(page, "babylon");
  const sessionId = await bootEngine(page, "babylon");
  await driveInteractions(page, { keyboard: true });
  await waitForEventTypes(request, sessionId, ["pointer_click", "camera_sample"]);

  await page.goto(DASHBOARD_URL);
  await page.getByPlaceholder("http://localhost:4318").fill(COLLECTOR_URL);
  await page.getByPlaceholder("utk_…").fill(API_KEY);
  await page.getByRole("button", { name: /load/i }).click();

  // --- View-direction dome (3D): Markers / Skydome toggle (#119) ---
  // The dome always has camera samples to render, so this toggle is a firm check.
  const dome = page.locator("section", { hasText: "View-direction dome (3D)" });
  await dome.scrollIntoViewIfNeeded();
  await expect(dome.getByRole("heading", { name: "View-direction dome (3D)" })).toBeVisible({
    timeout: 20_000,
  });
  const domeCanvas = dome.locator("canvas").first();
  await expect(domeCanvas).toBeVisible();
  const skydomeBtn = dome.getByRole("button", { name: "Skydome", exact: true });
  await expect(skydomeBtn).toBeVisible({ timeout: 20_000 });
  await skydomeBtn.click();
  await expect(domeCanvas).toBeVisible(); // mode switch rebuilds the scene, keeps the canvas
  await dome.getByRole("button", { name: "Markers", exact: true }).click();
  await expect(domeCanvas).toBeVisible();

  // Reset-focus control (#91): a recenter button sits with the zoom controls on
  // every orbit panel. We can't assert the 3D pivot pixels, but the DOM button
  // must render and click without tearing down the canvas. Double-click focus
  // itself relies on canvas picking, which is unit-tested (flaky over WebGL).
  const recenter = dome.getByRole("button", { name: "Reset camera focus to center" });
  await expect(recenter).toBeVisible({ timeout: 20_000 });
  await recenter.click();
  await expect(domeCanvas).toBeVisible();

  // --- Flow Sankey (3D): camera-mode + two-stage toggles (#120–#122) ---
  const flow = page.locator("section", { hasText: "Flow Sankey (3D)" });
  await flow.scrollIntoViewIfNeeded();
  await expect(flow.getByRole("heading", { name: "Flow Sankey (3D)" })).toBeVisible();
  // The main WebGL canvas is first; two-stage mode adds a second (minimap) canvas.
  const flowCanvas = flow.locator("canvas").first();
  await expect(flowCanvas).toBeVisible();

  // The Walk/Orbit/All camera-mode group renders once the self-fetch resolves.
  // Give it a chance, then exercise it if present (an empty flow stays at the
  // "no links" state with no controls — tolerated rather than failed). The
  // dashboard boots on "all scenes", so sibling specs' sessions are in scope too:
  // Orbit is disabled whenever any of them reported first-person samples (a
  // three-based connector classifies every perspective camera as first-person),
  // in which case Walk is the mode to toggle. Either way the toggle must rebuild
  // the scene without tearing down the canvas.
  const allBtn = flow.getByRole("button", { name: "All", exact: true });
  await allBtn.waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
  if (await allBtn.isVisible()) {
    const orbitBtn = flow.getByRole("button", { name: "Orbit", exact: true });
    const walkBtn = flow.getByRole("button", { name: "Walk", exact: true });
    await ((await orbitBtn.isEnabled()) ? orbitBtn : walkBtn).click();
    await expect(flowCanvas).toBeVisible();
    await allBtn.click();
    await expect(flowCanvas).toBeVisible();
  }

  // The Aggregate/Two-stage toggle only appears for multi-standpoint scenes;
  // exercise it when present.
  const twoStageBtn = flow.getByRole("button", { name: "Two-stage", exact: true });
  if (await twoStageBtn.isVisible()) {
    await twoStageBtn.click();
    await expect(flowCanvas).toBeVisible();
    await flow.getByRole("button", { name: "Aggregate", exact: true }).click();
    await expect(flowCanvas).toBeVisible();
  }
});
