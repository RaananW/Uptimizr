import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";

import { API_KEY, COLLECTOR_URL, DASHBOARD_URL, PROJECT_ID } from "./constants.js";
import { waitForEventTypes } from "./helpers/capture.js";

/**
 * Full-stack spec for the part-popularity leaderboard (#74).
 *
 * The panel once asked `/api/v1/meshes/trend` for more rows than the route
 * accepts, so the collector refused it and the panel failed for every project.
 * Only a real dashboard against a real collector shows that.
 */
test("part-popularity leaderboard loads and ranks clicked meshes", async ({ page, request }) => {
  const sessionId = "mesh-leaderboard-s1";
  // Within the dashboard's default range, the last hour.
  const base = Date.now() - 40 * 60_000;
  const res = await request.post(`${COLLECTOR_URL}/api/v1/collect`, {
    data: {
      events: [0, 1, 2].map((i) => ({
        type: "pointer_click" as const,
        projectId: PROJECT_ID,
        sessionId,
        sdkVersion: "0.0.0-e2e",
        ts: base + i * 10 * 60_000,
        screen: [0.5, 0.5],
        hitMesh: "leaderboard-crate",
      })),
    },
  });
  expect(res.ok(), `seeding clicks (got ${res.status()}: ${await res.text()})`).toBeTruthy();
  await waitForEventTypes(request, sessionId, ["pointer_click"]);

  const trend = page.waitForResponse((r) => r.url().includes("/api/v1/meshes/trend"));
  await page.goto(DASHBOARD_URL);
  await page.getByPlaceholder("http://localhost:4318").fill(COLLECTOR_URL);
  await page.getByPlaceholder("utk_…").fill(API_KEY);
  await page.getByRole("button", { name: /load/i }).click();
  const panel = page.locator("section", { hasText: "Part-popularity leaderboard" }).first();
  // The panel loads when it is scrolled to.
  await panel.scrollIntoViewIfNeeded();
  expect((await trend).status()).toBe(200);
  // Which meshes rank depends on what other specs captured, so only check that some do.
  await expect(panel.locator("ol > li").first()).toBeVisible({ timeout: 20_000 });
  await expect(panel.getByText(/Could not load/)).toHaveCount(0);
});

test("a leaderboard of the previous scene is marked, also when it is incomplete", async ({
  page,
  request,
}) => {
  const run = randomUUID().slice(0, 8);
  const [full, small] = [`leaderboard-full-${run}`, `leaderboard-small-${run}`];
  const res = await request.post(`${COLLECTOR_URL}/api/v1/collect`, {
    data: {
      events: [full, small].map((sceneId) => ({
        type: "pointer_click" as const,
        projectId: PROJECT_ID,
        sessionId: `${sceneId}-s`,
        sdkVersion: "0.0.0-e2e",
        ts: Date.now() - 60_000,
        sceneId,
        screen: [0.5, 0.5],
        hitMesh: `mesh-of-${sceneId}`,
      })),
    },
  });
  expect(res.ok(), `seeding clicks (got ${res.status()}: ${await res.text()})`).toBeTruthy();

  // One scene fills the row cap. The other one's trend takes a while.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const sceneOf = (url: string) => new URL(url).searchParams.get("scene");
  await page.route(/\/meshes\/sources\?/, async (route) => {
    if (sceneOf(route.request().url()) !== full) return route.fallback();
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      mesh: `mesh-of-${full}-${i}`,
      source: "mouse",
      count: 2000 - i,
    }));
    await route.fulfill({ json: rows });
  });
  await page.route(/\/meshes\/trend\?/, async (route) => {
    if (sceneOf(route.request().url()) === small) await held;
    await route.fallback();
  });

  await page.goto(DASHBOARD_URL);
  await page.getByPlaceholder("http://localhost:4318").fill(COLLECTOR_URL);
  await page.getByPlaceholder("utk_…").fill(API_KEY);
  await page.getByRole("button", { name: /load/i }).click();
  const scene = page.getByRole("combobox", { name: "Scene" });
  await scene.selectOption(full);

  const panel = page.locator('[data-panel-id="mesh-leaderboard"]');
  await panel.scrollIntoViewIfNeeded();
  const updating = panel.getByText("Updating…");
  const incomplete = panel.getByText(/too many meshes to read in full/);
  await expect(panel.getByText(`mesh-of-${full}-0`, { exact: true })).toBeVisible();
  await expect(incomplete).toBeVisible();
  await expect(updating).toHaveCount(0);

  // The note belongs to the old rows, so it stays with them, under the mark.
  await scene.selectOption(small);
  await expect(updating).toBeVisible();
  const body = panel.locator('[aria-busy="true"]');
  await expect(body.getByText(`mesh-of-${full}-0`, { exact: true })).toBeVisible();
  await expect(body.getByText(/too many meshes to read in full/)).toBeVisible();

  release();
  await expect(panel.getByText(`mesh-of-${small}`, { exact: true })).toBeVisible();
  await expect(panel.locator("ol > li")).toHaveCount(1);
  await expect(incomplete).toHaveCount(0);
  await expect(updating).toHaveCount(0);
});
