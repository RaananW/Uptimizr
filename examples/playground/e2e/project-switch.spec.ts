import { randomUUID } from "node:crypto";

import { expect, test, type Page, type Route } from "@playwright/test";

import {
  API_KEY,
  COLLECTOR_URL,
  DASHBOARD_URL,
  PROJECT_ID,
  RENDERER_API_KEY,
  RENDERER_PROJECT_ID,
} from "./constants.js";

/**
 * Nothing of the previous project may stay when the dashboard moves to another one
 * (#408): not its panels, filters, scenes or live visitors, and not an answer or a
 * refetch that was still on its way.
 */

const PROJECT_A = { id: PROJECT_ID, name: "Project A", apiKey: API_KEY };
const PROJECT_B = { id: RENDERER_PROJECT_ID, name: "Project B", apiKey: RENDERER_API_KEY };

/** A panel spec as `/api/v1/panels` lists it. */
const PINNED = [
  {
    id: "pinned-in-a",
    projectId: PROJECT_ID,
    spec: {
      v: 1,
      title: "Pinned in A",
      chart: "table",
      encoding: {},
      query: { v: 1, metric: "top_meshes", range: "inherit", limit: 10 },
    },
    authorKind: "agent",
    authorKeyId: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
];

/** A new session of project A, in a scene of its own. */
function newSession() {
  const id = randomUUID();
  return { sessionId: `${id.slice(0, 12)}-switch`, sceneId: `switch-${id.slice(0, 8)}` };
}

async function send(session: ReturnType<typeof newSession>, type = "frame_perf"): Promise<void> {
  const base = { projectId: PROJECT_ID, sdkVersion: "0.0.0-e2e", ts: Date.now(), ...session };
  const event = type === "frame_perf" ? { ...base, type, fps: 58 } : { ...base, type };
  const res = await fetch(`${COLLECTOR_URL}/api/v1/collect`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ events: [event] }),
  });
  expect(res.ok, `ingest should succeed (${res.status})`).toBe(true);
}

/** The API key and path of every query the page sends. */
function recordRequests(page: Page) {
  const requests: { key: string; path: string; url: URL }[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    const key = request.headers()["x-api-key"];
    if (url.origin === COLLECTOR_URL && key) {
      requests.push({ key, path: url.pathname.replace("/api/v1/", ""), url });
    }
  });
  return requests;
}

/** Hold the requests that `matches` until the returned function is called. */
async function hold(page: Page, url: RegExp, matches: (route: Route) => boolean) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let seen = () => {};
  const arrived = new Promise<void>((resolve) => (seen = resolve));
  await page.route(url, async (route) => {
    if (matches(route)) {
      seen();
      await held;
    }
    await route.fallback();
  });
  return { arrived, release };
}

const usesKey = (key: string) => (route: Route) => route.request().headers()["x-api-key"] === key;

const picker = (page: Page) => page.getByRole("combobox", { name: "Project" });
const sceneFilter = (page: Page) => page.getByRole("combobox", { name: "Scene" });
const loadButton = (page: Page) => page.getByRole("button", { name: /^load$/i });
const sceneHealth = (page: Page) =>
  page.getByRole("heading", { name: "Scene health", exact: true });

/** Open the dashboard with a project picker that offers A and B, with A picked. */
async function openWithPicker(page: Page): Promise<void> {
  await page.route("**/api/projects", (route) => route.fulfill({ json: [PROJECT_A, PROJECT_B] }));
  await page.goto(DASHBOARD_URL);
  await page.getByPlaceholder("http://localhost:4318").fill(COLLECTOR_URL);
  await picker(page).selectOption(PROJECT_A.id);
}

/** Load another project by its key, as someone without a project picker does. */
async function loadKey(page: Page, key: string): Promise<void> {
  await page.getByPlaceholder("utk_…").fill(key);
  await loadButton(page).click();
}

async function openProjectA(page: Page): Promise<void> {
  await page.goto(DASHBOARD_URL);
  await page.getByPlaceholder("http://localhost:4318").fill(COLLECTOR_URL);
  await loadKey(page, API_KEY);
  await expect(sceneHealth(page)).toBeVisible({ timeout: 20_000 });
}

test("a waiting live refetch doesn't bring back the project before", async ({ page }) => {
  const session = newSession();
  await send(session, "session_start");
  const requests = recordRequests(page);
  await openWithPicker(page);
  await loadButton(page).click();
  await expect(page.getByText(/\d+ live now/)).toBeVisible({ timeout: 30_000 });

  // The first event refetches at once, the second one waits for the 5 s throttle.
  const refetches = () => requests.filter((r) => r.path === "heatmaps/position").length;
  const before = refetches();
  await send(session);
  await expect.poll(refetches, { timeout: 15_000 }).toBeGreaterThan(before);
  await send(session);
  await expect(page.getByText("frame_perf").nth(1)).toBeVisible();

  await picker(page).selectOption(PROJECT_B.id);
  await expect(sceneHealth(page)).toHaveCount(0);
  await page.waitForTimeout(500);
  requests.length = 0;
  await page.waitForTimeout(6_500);
  await expect(sceneHealth(page)).toHaveCount(0);
  expect(requests).toEqual([]);

  await loadButton(page).click();
  await expect(sceneHealth(page)).toBeVisible();
  await expect.poll(() => requests.length).toBeGreaterThan(5);
  expect(new Set(requests.map((r) => r.key))).toEqual(new Set([RENDERER_API_KEY]));
});

test("a late answer doesn't open the project before", async ({ page }) => {
  await openWithPicker(page);
  const scenes = await hold(page, /\/api\/v1\/scenes\?/, usesKey(API_KEY));
  await loadButton(page).click();
  await scenes.arrived;
  await picker(page).selectOption(PROJECT_B.id);
  await expect(sceneHealth(page)).toHaveCount(0);
  const answered = page.waitForResponse(/\/api\/v1\/scenes\?/);
  scenes.release();
  await answered;
  await page.waitForTimeout(1_000);
  await expect(sceneHealth(page)).toHaveCount(0);
  await expect(picker(page)).toHaveValue(PROJECT_B.id);
});

test("a session clicked just before the switch doesn't open in the new project", async ({
  page,
}) => {
  await send(newSession(), "session_start");
  await openProjectA(page);
  const sessions = page.locator('[data-panel-id="sessions"]');
  await sessions.scrollIntoViewIfNeeded();
  const meta = await hold(page, /\/sessions\/[^/]+\/meta/, usesKey(API_KEY));
  await sessions.locator("tbody tr").first().click();
  await meta.arrived;

  const allSessions = page.getByRole("button", { name: /all sessions/i });
  await loadKey(page, RENDERER_API_KEY);
  await expect(allSessions).toHaveCount(0);
  const answered = page.waitForResponse(/\/sessions\/[^/]+\/meta/);
  meta.release();
  await answered;
  await page.waitForTimeout(1_000);
  await expect(allSessions).toHaveCount(0);
  await expect(sceneHealth(page)).toBeVisible();
});

test("loading the same project again doesn't reopen a session that was opening", async ({
  page,
}) => {
  await send(newSession(), "session_start");
  await openProjectA(page);
  const sessions = page.locator('[data-panel-id="sessions"]');
  await sessions.scrollIntoViewIfNeeded();
  const meta = await hold(page, /\/sessions\/[^/]+\/meta/, usesKey(API_KEY));
  await sessions.locator("tbody tr").first().click();
  await meta.arrived;

  const allSessions = page.getByRole("button", { name: /all sessions/i });
  await expect(allSessions).toBeVisible();
  await loadButton(page).click();
  await expect(allSessions).toHaveCount(0);
  const answered = page.waitForResponse(/\/sessions\/[^/]+\/meta/);
  meta.release();
  await answered;
  await page.waitForTimeout(1_000);
  await expect(allSessions).toHaveCount(0);
  await expect(sceneHealth(page)).toBeVisible();
});

test("Load without a key stays on the project list", async ({ page }) => {
  await openWithPicker(page);
  await loadButton(page).click();
  await expect(sceneHealth(page)).toBeVisible({ timeout: 20_000 });
  await picker(page).selectOption(PROJECT_B.id);
  await loadKey(page, "");
  await expect(page.getByText("An API key is required.")).toBeVisible();
  await expect(page.locator("[data-panel-id]")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: PROJECT_B.name })).toBeVisible();
});

test("the scene filter and the scene list go with the project", async ({ page }) => {
  const session = newSession();
  await send(session, "session_start");
  const requests = recordRequests(page);
  await openProjectA(page);
  await sceneFilter(page).selectOption(session.sceneId);
  await expect
    .poll(() => requests.some((r) => r.url.searchParams.get("scene") === session.sceneId))
    .toBe(true);

  requests.length = 0;
  await loadKey(page, RENDERER_API_KEY);
  const ofB = () => requests.filter((r) => r.key === RENDERER_API_KEY);
  await expect.poll(() => ofB().length).toBeGreaterThan(5);
  await expect(sceneFilter(page)).toHaveValue("");
  expect(ofB().filter((r) => r.url.searchParams.has("scene"))).toEqual([]);

  // A key the collector refuses leaves no scenes of another project to pick.
  await loadKey(page, API_KEY);
  await expect(sceneFilter(page).locator(`option[value="${session.sceneId}"]`)).toHaveCount(1);
  await loadKey(page, "utk_no_such_key");
  await expect(page.getByText(/^401/)).toBeVisible();
  await expect(sceneFilter(page).locator("option")).toHaveText(["All scenes"]);
});

test("Load works while the page is refetching on its own", async ({ page }) => {
  await openProjectA(page);
  await expect(page.getByText("Up to date")).toBeVisible();

  // A filter change makes the page refetch, and the answer takes a while.
  const scenes = await hold(page, /\/api\/v1\/scenes\?/, usesKey(API_KEY));
  await page.getByRole("button", { name: "Last 7 days" }).click();
  await scenes.arrived;
  await expect(page.getByText("Refreshing…")).toBeVisible();

  // Load the next key with a plain mouse click, which doesn't wait for the button.
  await page.getByPlaceholder("utk_…").fill("utk_no_such_key");
  const button = (await page.locator("form button[type=submit]").boundingBox())!;
  await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
  await expect(page.getByText(/^401/)).toBeVisible();

  // The refetch of the project before answers late, and changes nothing.
  const answered = page.waitForResponse(
    (r) => r.url().includes("/api/v1/scenes?") && r.request().headers()["x-api-key"] === API_KEY,
  );
  scenes.release();
  await answered;
  await page.waitForTimeout(1_000);
  await expect(page.getByText(/^401/)).toBeVisible();
  await expect(sceneFilter(page).locator("option")).toHaveText(["All scenes"]);
});

test("live visitors and pinned panels go with the project", async ({ page }) => {
  await send(newSession(), "session_start");
  await page.route(/\/api\/v1\/panels(\?|$)/, async (route) => {
    if (!usesKey(API_KEY)(route)) return route.fallback();
    await route.fulfill({ json: PINNED });
  });
  await openProjectA(page);
  await expect(page.getByText(/^Sessions \([1-9]\d*\)$/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Pinned in A" })).toHaveCount(1);

  // The new project's own answers take a while.
  const token = await hold(page, /\/api\/v1\/live\/token/, usesKey(RENDERER_API_KEY));
  const panels = await hold(page, /\/api\/v1\/panels(\?|$)/, usesKey(RENDERER_API_KEY));
  await loadKey(page, RENDERER_API_KEY);
  await Promise.all([token.arrived, panels.arrived]);
  await expect(page.getByText("Sessions (0)")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Pinned in A" })).toHaveCount(0);
  token.release();
  panels.release();
});
