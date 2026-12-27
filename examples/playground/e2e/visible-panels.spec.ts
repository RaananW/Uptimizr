import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { API_KEY, COLLECTOR_URL, DASHBOARD_URL, PROJECT_ID } from "./constants.js";

/**
 * The overview loads only what the viewer can see (#408): a panel queries when it
 * first scrolls into view, not while it is collapsed, and a live refetch touches
 * only the panels on screen. The specs count the requests the browser really sends
 * to the collector, against a real live stream.
 */

/** The collector's default `COLLECTOR_RATE_LIMIT_MAX`, per minute. */
const DEFAULT_RATE_LIMIT = 600;

/** Post one batch per session, each in a scene of its own, as concurrent visitors would. */
async function sendVisitors(sessions: string[], opts: { start?: boolean } = {}): Promise<void> {
  await Promise.all(
    sessions.map(async (sessionId, i) => {
      const base = {
        projectId: PROJECT_ID,
        sessionId,
        sdkVersion: "0.0.0-e2e",
        ts: Date.now(),
        sceneId: `visible-panels-${i}`,
      };
      const events = [
        ...(opts.start ? [{ ...base, type: "session_start" }] : []),
        { ...base, type: "frame_perf", fps: 58 },
      ];
      const res = await fetch(`${COLLECTOR_URL}/api/v1/collect`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ events }),
      });
      expect(res.ok, `ingest should succeed (${res.status})`).toBe(true);
    }),
  );
}

/** Record the path of every query the page sends to the collector. */
function recordRequests(page: Page): string[] {
  const paths: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === COLLECTOR_URL) paths.push(url.pathname.replace("/api/v1/", ""));
  });
  return paths;
}

async function openOverview(page: Page): Promise<void> {
  await page.goto(DASHBOARD_URL);
  await page.getByPlaceholder("http://localhost:4318").fill(COLLECTOR_URL);
  await page.getByPlaceholder("utk_…").fill(API_KEY);
  await page.getByRole("button", { name: /load/i }).click();
  await expect(page.getByRole("heading", { name: "Scene health", exact: true })).toBeVisible({
    timeout: 20_000,
  });
}

const cell = (page: Page, id: string) => page.locator(`[data-panel-id="${id}"]`);

/** Wait until the page has sent no query for a second. */
async function settled(page: Page, requests: string[]): Promise<void> {
  let seen = -1;
  await expect
    .poll(
      async () => {
        const quiet = requests.length === seen;
        seen = requests.length;
        return quiet;
      },
      { intervals: [1_000], timeout: 20_000 },
    )
    .toBe(true);
}

test("a panel loads when it scrolls into view, and not while collapsed", async ({ page }) => {
  await sendVisitors([`e2e-visible-${randomUUID()}`], { start: true });
  const requests = recordRequests(page);
  await openOverview(page);
  await cell(page, "scene-health").scrollIntoViewIfNeeded();
  await expect.poll(() => requests.includes("event-counts")).toBe(true);
  await settled(page, requests);

  // The last panels of a long page have not asked for anything.
  expect(requests).not.toContain("heatmaps/click-rays");
  expect(requests).not.toContain("subscriptions");

  await cell(page, "subscriptions").scrollIntoViewIfNeeded();
  await expect.poll(() => requests.includes("subscriptions")).toBe(true);
  await expect(cell(page, "subscriptions").getByText("Loading…")).toHaveCount(0);

  // Collapsed by default: in view, and still silent until it is opened.
  const traversal = cell(page, "scene-traversal");
  await traversal.scrollIntoViewIfNeeded();
  await settled(page, requests);
  expect(requests).not.toContain("camera/distance");
  await traversal.getByRole("button", { name: /Scene traversal/, expanded: false }).click();
  await expect.poll(() => requests.includes("camera/distance")).toBe(true);
});

test("opening a session from far down the page loads only the panels at its top", async ({
  page,
}) => {
  const sessionId = `e2e-visible-${randomUUID()}`;
  await sendVisitors([sessionId], { start: true });
  const requests = recordRequests(page);
  await openOverview(page);

  await cell(page, "sessions").scrollIntoViewIfNeeded();
  // Sessions of this file share their first 12 characters; any of them will do.
  const row = cell(page, "sessions").getByText(sessionId.slice(0, 12), { exact: true }).first();
  await expect(row).toBeVisible();
  await settled(page, requests);

  requests.length = 0;
  await row.click();
  await expect(page.getByRole("button", { name: /all sessions/i })).toBeVisible();
  await expect.poll(() => requests.some((path) => path.startsWith("sessions/"))).toBe(true);
  await settled(page, requests);
  // In the middle of the drill-down, between the sessions table and the top.
  expect(requests).not.toContain("perf/distribution");
});

test("a live refetch touches only the panels on screen", async ({ page }) => {
  test.setTimeout(90_000);
  const sessions = Array.from({ length: 3 }, () => `e2e-visible-${randomUUID()}`);
  await sendVisitors(sessions, { start: true });
  const requests = recordRequests(page);
  await openOverview(page);
  await expect(page.getByText(/\d+ live now/)).toBeVisible({ timeout: 30_000 });

  // Load a panel far down the page, then leave it for one near the top.
  await cell(page, "stability").scrollIntoViewIfNeeded();
  await expect.poll(() => requests.includes("perf/stability")).toBe(true);
  await cell(page, "scene-health").scrollIntoViewIfNeeded();
  await settled(page, requests);

  // Three visitors in three scenes, one batch a second each.
  requests.length = 0;
  const seconds = 15;
  for (let i = 0; i < seconds; i++) {
    await sendVisitors(sessions);
    await page.waitForTimeout(1_000);
  }
  const live = [...requests];

  // The visible panels kept refetching; the one that was scrolled away did not.
  expect(live.filter((path) => path === "event-counts").length).toBeGreaterThanOrEqual(2);
  expect(live).not.toContain("perf/stability");
  // Interleaved scenes must not bypass the 5 s throttle (one more for the edges).
  expect(live.filter((path) => path === "event-counts").length).toBeLessThanOrEqual(5);
  expect(
    live.length * (60 / seconds),
    "a live overview stays under the default rate limit",
  ).toBeLessThan(DEFAULT_RATE_LIMIT);

  // Back in view, it catches up on what it missed.
  await cell(page, "stability").scrollIntoViewIfNeeded();
  await expect.poll(() => requests.includes("perf/stability")).toBe(true);
});
