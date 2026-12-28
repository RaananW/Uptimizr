import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import {
  API_KEY,
  COLLECTOR_URL,
  DASHBOARD_URL,
  PROJECT_ID,
  RENDERER_API_KEY,
} from "./constants.js";

/**
 * The overview loads only what the viewer can see (#408): a panel queries when it is
 * about to scroll into view, not while it is collapsed, and a live refetch touches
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

/** Post one event to the collector. */
async function collect(event: Record<string, unknown>): Promise<void> {
  const base = { projectId: PROJECT_ID, sdkVersion: "0.0.0-e2e", ts: Date.now() };
  const res = await fetch(`${COLLECTOR_URL}/api/v1/collect`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ events: [{ ...base, ...event }] }),
  });
  expect(res.ok, `ingest should succeed (${res.status})`).toBe(true);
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

/**
 * Count what the page's live stream receives, by session. Call it before the page loads:
 * the listener is then added before the page's own, and both run in the same task, so a
 * counted event has been handled.
 */
async function watchLiveStream(page: Page) {
  interface Stream {
    open: boolean;
    received: Record<string, number>;
  }
  await page.addInitScript(() => {
    const stream: Stream = { open: false, received: {} };
    Object.assign(window, { liveStream: stream });
    const Native = window.EventSource;
    window.EventSource = class extends Native {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        if (!String(url).includes("/live/stream")) return;
        this.addEventListener("open", () => (stream.open = true));
        this.addEventListener("error", () => (stream.open = false));
        this.addEventListener("event", (message) => {
          const { sessionId } = JSON.parse(message.data) as { sessionId: string };
          stream.received[sessionId] = (stream.received[sessionId] ?? 0) + 1;
        });
      }
    };
  });
  return () => page.evaluate(() => (window as unknown as { liveStream: Stream }).liveStream);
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

test("data for the previous scene is marked until the new scene's is in", async ({ page }) => {
  const run = randomUUID().slice(0, 8);
  const [sceneA, sceneB] = [`marked-a-${run}`, `marked-b-${run}`];
  for (const sceneId of [sceneA, sceneB]) {
    await collect({
      type: "mesh_interaction",
      sessionId: `e2e-marked-${randomUUID()}`,
      sceneId,
      mesh: `mesh-of-${sceneId}`,
      kind: "pick",
    });
  }
  await openOverview(page);
  const kinds = cell(page, "mesh-interaction-kinds");
  const scene = page.getByRole("combobox", { name: "Scene" });
  await scene.selectOption(sceneA);
  await kinds.scrollIntoViewIfNeeded();
  await expect(kinds.getByText(`mesh-of-${sceneA}`)).toBeVisible();
  await expect(kinds.getByText("Updating…")).toHaveCount(0);

  // A slow collector, and a scene change while the panel is out of view.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/meshes\/kinds\?/, async (route) => {
    await held;
    await route.continue();
  });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await scene.selectOption(sceneB);
  await kinds.scrollIntoViewIfNeeded();

  // The old rows hold the panel's height, but nobody can take them for the new scene's.
  await expect(kinds.getByText(`mesh-of-${sceneA}`)).toBeVisible();
  await expect(kinds.getByText("Updating…")).toBeVisible();
  await expect(kinds.locator('[aria-busy="true"]')).toHaveCount(1);
  await expect(page.getByRole("status").filter({ hasText: "Updating panels…" })).toHaveCount(1);

  release();
  await expect(kinds.getByText(`mesh-of-${sceneB}`)).toBeVisible();
  await expect(kinds.getByText(`mesh-of-${sceneA}`)).toHaveCount(0);
  await expect(kinds.getByText("Updating…")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Updating panels…" })).toHaveCount(0);
});

test("scrolling up from the bottom doesn't move the panels being read", async ({ page }) => {
  test.setTimeout(120_000);
  await sendVisitors([`e2e-visible-${randomUUID()}`], { start: true });
  const requests = recordRequests(page);
  await openOverview(page);
  await page.evaluate(() =>
    window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" }),
  );
  await settled(page, requests);

  // In the page margin, where a canvas can't take the wheel for its own zoom.
  await page.mouse.move(4, 300);
  const step = 400;
  const moved: string[] = [];
  for (let i = 0; i < 12; i++) {
    const before = await page.evaluateHandle(() =>
      document.elementFromPoint(innerWidth / 2 - 60, 300)?.closest("[data-panel-id]"),
    );
    const topOf = () => before.evaluate((el) => el?.getBoundingClientRect().top ?? null);
    const top = await topOf();
    await page.mouse.wheel(0, -step);
    await settled(page, requests);
    // Between two panels there is nothing to compare.
    if (top == null) continue;
    const extra = Math.round((await topOf())! - top - step);
    const id = await before.evaluate((el) => el?.getAttribute("data-panel-id"));
    if (Math.abs(extra) > 5) moved.push(`${id} by ${extra}px`);
  }
  expect(moved).toEqual([]);
});

test("a new API key takes effect on Load, for every panel at once", async ({ page }) => {
  await sendVisitors([`e2e-visible-${randomUUID()}`], { start: true });
  const keys: string[] = [];
  page.on("request", (request) => {
    const key = request.headers()["x-api-key"];
    if (key) keys.push(key);
  });
  const requests = recordRequests(page);
  await openOverview(page);
  await cell(page, "subscriptions").scrollIntoViewIfNeeded();
  await expect.poll(() => requests.includes("subscriptions")).toBe(true);
  await settled(page, requests);

  // Typing alone changes nothing: a half-typed key belongs to no project.
  keys.length = 0;
  await page.getByPlaceholder("utk_…").fill(RENDERER_API_KEY);
  await cell(page, "scene-health").scrollIntoViewIfNeeded();
  await page.waitForTimeout(1_000);
  expect(keys).not.toContain(RENDERER_API_KEY);

  await page.getByRole("button", { name: /^load$/i }).click();
  await expect.poll(() => keys.includes(RENDERER_API_KEY)).toBe(true);
  await settled(page, requests);
  keys.length = 0;
  requests.length = 0;
  // Seen before with the first project, so it must ask again, and only for the second.
  await cell(page, "subscriptions").scrollIntoViewIfNeeded();
  await expect.poll(() => requests.includes("subscriptions")).toBe(true);
  expect(new Set(keys)).toEqual(new Set([RENDERER_API_KEY]));
});

test("the last event of a burst is refetched, also when a session was opened first", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const sessionId = `e2e-visible-${randomUUID()}`;
  await sendVisitors([sessionId], { start: true });
  /** The end of the time window of every scene health query. */
  const windows: number[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/event-counts")) windows.push(Number(url.searchParams.get("until")));
  });
  const requests = recordRequests(page);
  await openOverview(page);
  await expect(page.getByText(/\d+ live now/)).toBeVisible({ timeout: 30_000 });
  await cell(page, "scene-health").scrollIntoViewIfNeeded();
  await settled(page, requests);

  /** Send an event, wait for its refetch, and send another inside the throttle window. */
  const burst = async () => {
    const seen = windows.length;
    await sendVisitors([sessionId]);
    await expect.poll(() => windows.length, { timeout: 15_000 }).toBeGreaterThan(seen);
    await sendVisitors([sessionId]);
    return Date.now();
  };

  const last = await burst();
  await expect.poll(() => windows.at(-1), { timeout: 15_000 }).toBeGreaterThanOrEqual(last);

  // The same, but a session is open when the second refetch comes due.
  await cell(page, "sessions").scrollIntoViewIfNeeded();
  const row = cell(page, "sessions").getByText(sessionId.slice(0, 12), { exact: true }).first();
  await expect(row).toBeVisible();
  await cell(page, "scene-health").scrollIntoViewIfNeeded();
  await page.waitForTimeout(5_500);
  const missed = await burst();
  await row.click();
  await expect(page.getByRole("button", { name: /all sessions/i })).toBeVisible();
  await page.waitForTimeout(6_000);
  windows.length = 0;
  await page.getByRole("button", { name: /all sessions/i }).click();
  await cell(page, "scene-health").scrollIntoViewIfNeeded();
  await expect.poll(() => windows.length).toBeGreaterThan(0);
  expect(windows[0]).toBeGreaterThanOrEqual(missed);
});

test("a session opened right after a filter change stays open", async ({ page }) => {
  test.setTimeout(90_000);
  await page.clock.install();
  // The table shows the first 12 characters of an id, so make those unique.
  const sessionId = `${randomUUID().slice(0, 8)}-filter`;
  await sendVisitors([sessionId], { start: true });
  const requests = recordRequests(page);
  await openOverview(page);
  const row = cell(page, "sessions").getByText(sessionId.slice(0, 12), { exact: true });
  await cell(page, "sessions").scrollIntoViewIfNeeded();
  await expect(row).toBeVisible();
  await settled(page, requests);

  // The filter's reload is debounced. With the page's clock stopped, the click always
  // comes before it, as it did by chance on a fast machine.
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.getByRole("combobox", { name: "Scene" }).selectOption("visible-panels-0");
  await row.click();
  const back = page.getByRole("button", { name: /all sessions/i });
  await expect(back).toBeVisible();
  const reload = page.waitForRequest(/\/api\/v1\/scenes\?/);
  await page.clock.runFor(1_000);
  await reload;
  await settled(page, requests);
  await expect(back).toBeVisible();

  // A filter change after that closes the session, as before.
  await page.getByRole("combobox", { name: "Scene" }).selectOption("");
  await expect(back).toHaveCount(0);
});

test("two viewers of a live session stay under the default rate limit", async ({ page }) => {
  test.setTimeout(120_000);
  const liveStream = await watchLiveStream(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  // The page's timers follow this clock, so the result doesn't depend on the runner's speed.
  await page.clock.install();
  // The table shows the first 12 characters of an id, so make those unique.
  const sessionId = `${randomUUID().slice(0, 8)}-viewers`;
  await sendVisitors([sessionId], { start: true });

  const requests: string[] = [];
  const running = new Set<unknown>();
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== COLLECTOR_URL || url.pathname.includes("/live/")) return;
    running.add(request);
    requests.push(url.pathname);
  });
  page.on("requestfinished", (request) => running.delete(request));
  page.on("requestfailed", (request) => running.delete(request));

  await openOverview(page);
  // One scene, so that the result doesn't depend on how many scenes other specs left behind.
  await page.getByRole("combobox", { name: "Scene" }).selectOption("visible-panels-0");
  await cell(page, "sessions").scrollIntoViewIfNeeded();
  await cell(page, "sessions").getByText(sessionId.slice(0, 12), { exact: true }).click();
  const back = page.getByRole("button", { name: /all sessions/i });
  await expect(back).toBeVisible();
  // The part of the session view that asks for the most.
  await cell(page, "perf-churn").scrollIntoViewIfNeeded();
  await settled(page, requests);
  // From here on the page's clock stands still, and with it the stream's reconnect timer.
  await expect.poll(async () => (await liveStream()).open, { timeout: 30_000 }).toBe(true);

  await page.clock.pauseAt(Date.now() + 60_000);
  await settled(page, requests);
  requests.length = 0;
  const before = (await liveStream()).received[sessionId] ?? 0;
  const seconds = 20;
  for (let i = 0; i < seconds; i++) {
    await sendVisitors([sessionId]);
    await expect
      .poll(async () => (await liveStream()).received[sessionId] ?? 0, { timeout: 20_000 })
      .toBe(before + i + 1);
    await page.clock.runFor(1_000);
    await expect.poll(() => running.size, { timeout: 20_000 }).toBe(0);
  }
  await expect(back).toBeVisible();

  // Every refresh reads the session's events once. Live means more than one of them,
  // but no more than one every 5 s.
  const refreshes = requests.filter((path) => path.endsWith(`/${sessionId}/events`)).length;
  expect(refreshes).toBeGreaterThanOrEqual(2);
  expect(refreshes).toBeLessThanOrEqual(seconds / 5);
  expect(requests.filter((path) => path.endsWith("/perf/churn")).length).toBeGreaterThanOrEqual(2);
  const perMinute = requests.length * (60 / seconds);
  expect(2 * perMinute, "requests a minute of two viewers").toBeLessThan(DEFAULT_RATE_LIMIT);
});

test.describe("the last event before a live session opens", () => {
  /** An id whose first 12 characters, which the sessions table shows, are unique. */
  const newSession = () => `${randomUUID().slice(0, 8)}-opening`;

  /** Open the overview of a project with URLs of its own, and record a session's queries. */
  async function openProject(page: Page, sessionId: string) {
    const liveStream = await watchLiveStream(page);
    await page.route("**/api/projects", (route) =>
      route.fulfill({ json: [{ id: PROJECT_ID, name: "E2E", apiKey: API_KEY }] }),
    );
    // Without presence, no session goes live or ends during the test. Either reads data
    // again, at a moment that depends on the runner's speed.
    await page.route("**/api/v1/live/presence*", () => {});
    const queries: { path: string; until: number }[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin !== COLLECTOR_URL || url.searchParams.get("session") !== sessionId) return;
      queries.push({ path: url.pathname, until: Number(url.searchParams.get("until")) });
    });
    const requests = recordRequests(page);
    // One project without a scene loads by itself.
    await page.goto(DASHBOARD_URL);
    await expect.poll(async () => (await liveStream()).open, { timeout: 30_000 }).toBe(true);
    /** Send an event of the session, wait until the page has it, and return its time. */
    const sendEvent = async () => {
      const before = (await liveStream()).received[sessionId] ?? 0;
      const sent = Date.now();
      await sendVisitors([sessionId]);
      await expect
        .poll(async () => (await liveStream()).received[sessionId] ?? 0)
        .toBeGreaterThan(before);
      return sent;
    };
    return { queries, requests, sendEvent };
  }

  /** The id above an open session. The inspector shows it too, once it has loaded. */
  const opened = (page: Page, sessionId: string) =>
    page.getByRole("paragraph").filter({ hasText: sessionId });

  const open = async (page: Page, sessionId: string) => {
    await cell(page, "sessions").scrollIntoViewIfNeeded();
    await cell(page, "sessions").getByText(sessionId.slice(0, 12), { exact: true }).click();
    await expect(opened(page, sessionId)).toBeVisible();
  };

  test("is in its panels after a switch from another session", async ({ page }) => {
    test.setTimeout(90_000);
    const [first, second] = [newSession(), newSession()];
    await sendVisitors([first, second], { start: true });
    const { queries, requests, sendEvent } = await openProject(page, second);
    await open(page, second);
    await page.getByRole("button", { name: /all sessions/i }).click();
    await open(page, first);
    await settled(page, requests);

    const sent = await sendEvent();
    queries.length = 0;
    requests.length = 0;
    // Two steps back in one go: from the first session straight to the second.
    await page.evaluate(() => history.go(-2));
    await expect(opened(page, second)).toBeVisible();
    await expect.poll(() => queries.length).toBeGreaterThan(0);
    await settled(page, requests);

    expect(Math.min(...queries.map(({ until }) => until))).toBeGreaterThanOrEqual(sent);
    // Opening reads everything once: the panels, and the events for replay and inspector.
    const paths = queries.map(({ path }) => path);
    expect(paths).toEqual([...new Set(paths)]);
    expect(requests.filter((path) => path === `sessions/${second}/events`)).toHaveLength(2);
  });

  test("is in its panels when it arrives while the session's metadata loads", async ({ page }) => {
    test.setTimeout(90_000);
    const sessionId = newSession();
    await sendVisitors([sessionId], { start: true });
    const { queries, requests, sendEvent } = await openProject(page, sessionId);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/sessions\/[^/]+\/meta/, async (route) => {
      await held;
      await route.continue();
    });
    await open(page, sessionId);
    await settled(page, requests);
    // The inspector above the panels has grown, and only panels on screen refresh.
    await cell(page, "perf-summary").scrollIntoViewIfNeeded();
    await expect(cell(page, "perf-summary")).toBeInViewport();
    await settled(page, requests);

    const sent = await sendEvent();
    release();
    await expect
      .poll(() => Math.max(...queries.map(({ until }) => until)), { timeout: 20_000 })
      .toBeGreaterThanOrEqual(sent);
  });
});
