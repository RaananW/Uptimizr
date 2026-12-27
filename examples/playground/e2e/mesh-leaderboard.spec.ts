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
  expect((await trend).status()).toBe(200);

  const panel = page.locator("section", { hasText: "Part-popularity leaderboard" }).first();
  await panel.scrollIntoViewIfNeeded();
  // Which meshes rank depends on what other specs captured, so only check that some do.
  await expect(panel.locator("ol > li").first()).toBeVisible({ timeout: 20_000 });
  await expect(panel.getByText(/Could not load/)).toHaveCount(0);
});
