import { chromium } from "@playwright/test";

import { API_KEY, COLLECTOR_URL, DASHBOARD_URL, DELIVERY_API_KEY } from "./constants.js";
import { resolveE2eStore } from "./store.js";

/**
 * Stop unless the collector runs on the selected store. Otherwise a run could pass
 * without having touched that store, for example against a collector left running.
 */
async function assertCollectorStore(): Promise<void> {
  const { kind } = await resolveE2eStore();
  // The collector caches a project's context for 30 s, so read the one no spec reads.
  const res = await fetch(`${COLLECTOR_URL}/api/v1/context`, {
    headers: { "x-api-key": DELIVERY_API_KEY },
  });
  if (!res.ok) throw new Error(`The collector refused the seeded key (HTTP ${res.status}).`);
  const { project } = (await res.json()) as { project: { store: string } };
  if (project.store !== kind) {
    throw new Error(`The collector runs on ${project.store}, but this run selected ${kind}.`);
  }
  console.log(`[e2e] The collector runs on ${kind}.`);
}

/**
 * Warm the dashboard up once, before any spec runs.
 *
 * The harness serves the dashboard with `next dev`, which compiles a route and
 * each lazily imported chunk (every 3D panel's engine module, the assistant) the
 * first time a browser asks for it. On a CI runner that takes a large part of a
 * 45 s test budget, and it was charged to whichever spec in a shard opened the
 * dashboard first, so that spec timed out at random steps. Loading the overview
 * here, scrolling every panel into view and opening the assistant compiles all of
 * it up front.
 *
 * A failed warm-up only warns: the specs still run, just against a cold server.
 */
export default async function globalSetup(): Promise<void> {
  await assertCollectorStore();
  const started = Date.now();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    // Opening the assistant reads the project context, which the collector then caches
    // for 30 s. The project is still empty here, so a spec that starts within that time
    // would be told so. Keep the read away from the collector: the assistant works without.
    await page.route(/\/api\/v1\/context(\?|$)/, (route) => route.fulfill({ status: 404 }));
    await page.goto(DASHBOARD_URL, { timeout: 120_000 });
    await page.getByPlaceholder("http://localhost:4318").fill(COLLECTOR_URL);
    await page.getByPlaceholder("utk_…").fill(API_KEY);
    await page.getByRole("button", { name: /load/i }).click();
    await page.getByText("Top meshes").waitFor({ timeout: 90_000 });

    // Panels mount their 3D views when scrolled into view; walk the page so each
    // one requests (and the dev server compiles) its chunks.
    const height = await page.evaluate(() => document.body.scrollHeight);
    for (let y = 0; y <= height; y += 600) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      await page.waitForTimeout(150);
    }
    await page.getByRole("button", { name: "Ask the assistant" }).click();
    await page.getByRole("region", { name: "Analytics assistant" }).waitFor({ timeout: 60_000 });
    await page.waitForLoadState("networkidle", { timeout: 60_000 });
    console.log(`[e2e] Dashboard warmed up in ${Math.round((Date.now() - started) / 1000)} s.`);
  } catch (err) {
    console.warn("[e2e] Dashboard warm-up failed; specs will hit a cold dev server.", err);
  } finally {
    await browser.close();
  }
}
