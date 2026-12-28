import { randomUUID } from "node:crypto";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { API_KEY, COLLECTOR_URL, DASHBOARD_URL, PROJECT_ID } from "./constants.js";
import { waitForEventTypes } from "./helpers/capture.js";

/**
 * Full-stack spec for the variant → conversion leaderboard (#150).
 *
 * The leaderboard ranks `custom` variant events (grouped by their `name`) by
 * views, and — once a "success" event is picked in-panel — shows each variant's
 * conversion rate. The signal is deterministic per-variant, so instead of driving
 * a real engine session (which floods the shared ingest rate-limiter, per the
 * graphics-diagnostics spec) we seed a handful of `custom` events straight to the
 * public ingest endpoint. This still exercises the real
 * collector → DuckDB → query API → dashboard path the SDK would.
 *
 * Seeded shape (variant → converting sessions):
 *   red   viewed by sA, sB, sC — sA + sB later fire `checkout` ⇒ 2 / 3 ≈ 67%
 *   blue  viewed by sB, sD     — only sB converts             ⇒ 1 / 2 =  50%
 *   green viewed by sC         — never converts               ⇒ 0 / 1 =   0%
 */

interface SeedEvent {
  sessionId: string;
  name: string;
  ts: number;
}

async function seedVariants(request: APIRequestContext): Promise<void> {
  // Base the timeline safely in the past: the dashboard's default range ends at
  // "now", so future-dated events would be filtered out of the panel.
  const base = Date.now() - 600_000;
  const rows: SeedEvent[] = [
    // sA: red → checkout (converts).
    { sessionId: "vlb-sA", name: "red", ts: base },
    { sessionId: "vlb-sA", name: "checkout", ts: base + 5000 },
    // sB: red → blue → checkout (both red and blue convert).
    { sessionId: "vlb-sB", name: "red", ts: base },
    { sessionId: "vlb-sB", name: "blue", ts: base + 2000 },
    { sessionId: "vlb-sB", name: "checkout", ts: base + 6000 },
    // sC: red → green (no conversion).
    { sessionId: "vlb-sC", name: "red", ts: base },
    { sessionId: "vlb-sC", name: "green", ts: base + 3000 },
    // sD: blue only (no conversion).
    { sessionId: "vlb-sD", name: "blue", ts: base },
  ];
  const res = await request.post(`${COLLECTOR_URL}/api/v1/collect`, {
    data: {
      events: rows.map((r) => ({
        type: "custom" as const,
        projectId: PROJECT_ID,
        sessionId: r.sessionId,
        sdkVersion: "0.0.0-e2e",
        ts: r.ts,
        name: r.name,
      })),
    },
  });
  expect(
    res.ok(),
    `seeding variants should succeed (got ${res.status()}: ${await res.text()})`,
  ).toBeTruthy();
}

async function loadDashboard(page: Page): Promise<void> {
  await page.goto(DASHBOARD_URL);
  await page.getByPlaceholder("http://localhost:4318").fill(COLLECTOR_URL);
  await page.getByPlaceholder("utk_…").fill(API_KEY);
  await page.getByRole("button", { name: /load/i }).click();
}

test("variant leaderboard ranks variants and reveals conversion after picking a success event", async ({
  page,
  request,
}) => {
  await seedVariants(request);
  // The ingest is async; wait until a seeded session's custom event is queryable.
  await waitForEventTypes(request, "vlb-sA", ["custom"]);

  await loadDashboard(page);

  const panel = page.locator("section", { hasText: "Variant → conversion leaderboard" }).first();
  await panel.scrollIntoViewIfNeeded();
  await expect(
    panel.getByRole("heading", { name: /Variant .* conversion leaderboard/ }),
  ).toBeVisible({ timeout: 20_000 });

  // The seeded variants are ranked in the panel body list (not the picker options).
  const list = panel.locator("ol");
  await expect(list.getByText("red", { exact: true })).toBeVisible();
  await expect(list.getByText("blue", { exact: true })).toBeVisible();
  await expect(list.getByText("green", { exact: true })).toBeVisible();

  // Pick the success event; the panel re-fetches and reveals conversion rates.
  await panel.getByRole("combobox").selectOption("checkout");
  await expect(panel.getByText("67%").first()).toBeVisible({ timeout: 20_000 });
  await expect(panel.getByText("50%").first()).toBeVisible();
});

/** Its own scene, so the events other specs leave behind are not part of the rest. */
const SIGNIFICANCE_SCENE = "vlb-significance";

test("the query API tests the variants it is asked to compare (#365)", async ({ request }) => {
  const base = Date.now() - 600_000;
  // 24 of 40 sessions convert after `oak`, 10 of 40 after `walnut`; `pine` is
  // seen by 2 sessions, too few to say anything about.
  const cohorts = [
    { name: "oak", sessions: 40, conversions: 24 },
    { name: "walnut", sessions: 40, conversions: 10 },
    { name: "pine", sessions: 2, conversions: 2 },
  ];
  const events = cohorts.flatMap(({ name, sessions, conversions }) =>
    Array.from({ length: sessions }, (_, i) => {
      const event = (custom: string, ts: number) => ({
        type: "custom",
        projectId: PROJECT_ID,
        sessionId: `vlb-${name}-${i}`,
        sceneId: SIGNIFICANCE_SCENE,
        ts,
        sdkVersion: "0.1.0",
        name: custom,
      });
      return i < conversions
        ? [event(name, base), event("order", base + 1000)]
        : [event(name, base)];
    }).flat(),
  );
  const res = await request.post(`${COLLECTOR_URL}/api/v1/collect`, { data: { events } });
  expect(res.ok(), `seeding failed (${res.status()}: ${await res.text()})`).toBeTruthy();
  await waitForEventTypes(request, "vlb-pine-1", ["custom"]);

  const leaderboard = async (params: Record<string, string>) => {
    const answer = await request.get(`${COLLECTOR_URL}/api/v1/variant-leaderboard`, {
      headers: { "x-api-key": API_KEY },
      params: { scene: SIGNIFICANCE_SCENE, ...params },
    });
    expect(answer.ok(), await answer.text()).toBeTruthy();
    const rows = (await answer.json()) as {
      variant: string;
      sessions: number;
      conversions: number;
      started_sessions: number | null;
      rest_sessions: number | null;
      p: number | null;
      ci95: [number | null, number | null];
    }[];
    return Object.fromEntries(rows.map((row) => [row.variant, row]));
  };

  const conversion = JSON.stringify({ type: "custom", name: "order" });
  const testVariants = JSON.stringify(["oak", "walnut", "pine"]);
  const judged = await leaderboard({ conversion, testVariants });
  expect(judged.oak).toMatchObject({ sessions: 40, conversions: 24 });
  // One variant per session here, so those are also the sessions that started with it.
  expect(judged.oak).toMatchObject({ started_sessions: 40, rest_sessions: 42 });
  expect(judged.oak!.p).toBeLessThan(0.05);
  expect(judged.oak!.ci95[0]).toBeGreaterThan(0);
  expect(judged.walnut!.p).toBeLessThan(0.05);
  expect(judged.walnut!.ci95[1]).toBeLessThan(0);
  // A perfect rate from two sessions is not a finding, and nobody named `order`.
  expect(judged.pine).toMatchObject({ conversions: 2, p: null, ci95: [null, null] });
  expect(judged.order).toMatchObject({ started_sessions: null, p: null, ci95: [null, null] });

  // Nobody asked for a test.
  const unjudged = await leaderboard({ conversion });
  expect(unjudged.oak).toMatchObject({ conversions: 24, started_sessions: null, p: null });

  // A test without a success event has no answer.
  const refused = await request.get(`${COLLECTOR_URL}/api/v1/variant-leaderboard`, {
    headers: { "x-api-key": API_KEY },
    params: { testVariants },
  });
  expect(refused.status()).toBe(400);
});

test("the chosen success event survives a live refresh", async ({ page, request }) => {
  // In a scene of its own, so that nothing else changes the rates.
  const run = randomUUID().slice(0, 8);
  const sceneId = `variants-${run}`;
  const collect = async (session: string, name: string, ts: number) => {
    const res = await request.post(`${COLLECTOR_URL}/api/v1/collect`, {
      data: {
        events: [
          {
            type: "custom",
            projectId: PROJECT_ID,
            sessionId: `vlb-${run}-${session}`,
            sdkVersion: "0.0.0-e2e",
            sceneId,
            ts,
            name,
          },
        ],
      },
    });
    expect(res.ok(), `ingest should succeed (got ${res.status()})`).toBeTruthy();
  };
  const base = Date.now() - 60_000;
  await collect("a", "oak", base);
  await collect("a", "order", base + 1_000);

  await loadDashboard(page);
  await page.getByRole("combobox", { name: "Scene" }).selectOption(sceneId);
  const panel = page.locator('[data-panel-id="variant-leaderboard"]');
  await panel.scrollIntoViewIfNeeded();
  const oak = panel.locator("ol > li").filter({ hasText: "oak" });
  await expect(oak).toBeVisible({ timeout: 20_000 });
  const success = panel.getByRole("combobox");
  await success.selectOption("order");
  await expect(oak.getByText("100%")).toBeVisible();

  // A second visitor looks at the same variant and leaves: live data brings the rate down.
  await collect("b", "oak", Date.now());
  await expect(oak.getByText("50%")).toBeVisible({ timeout: 20_000 });
  await expect(success).toHaveValue("order");
});
