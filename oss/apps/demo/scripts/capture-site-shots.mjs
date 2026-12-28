// Capture the dashboard panels shown on the marketing homepage ("Inside the
// dashboard") -> oss/apps/web/src/assets/dashboard/*.png
//
// The panels are the real dashboard, served by the built demo. The visits in them
// are made up: the demo starts empty, so this script loads the playground's gallery
// scene, sends a fixed set of generated sessions to the demo's collect route, and
// screenshots each panel. The random numbers are seeded, so every run draws the
// same visits.
//
// Run it by hand after the dashboard's look changes, then look at the pictures:
//
//   pnpm build
//   pnpm --filter @uptimizr/demo exec playwright install chromium   (first time only)
//   pnpm --filter @uptimizr/demo preview                            (leave running)
//   node oss/apps/demo/scripts/capture-site-shots.mjs
//
// The visitors' routes below follow the gallery's floor plan
// (examples/playground/src/engines/babylon-walkable.ts). If that changes, so must they.

/* global document, fetch, localStorage, location, navigator, Response, window */

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

const DEMO_URL = "http://localhost:4320";
const API_KEY = "demo-read-key"; // public, see src/store/constants.ts
const SCENE = "gallery";
const OUT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../web/src/assets/dashboard",
);
/** Generous: every 3D panel renders in software here. */
const TIMEOUT = 120_000;

// --- Generated visits ---------------------------------------------------------

/** Seeded random numbers in [0, 1) (mulberry32). */
function seeded(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = seeded(20);
const between = (min, max) => min + rand() * (max - min);
const pick = (items) => items[Math.floor(rand() * items.length)];
const normalize = (v) => {
  const length = Math.hypot(...v) || 1;
  return v.map((n) => n / length);
};
const direction = (from, to) => normalize(to.map((n, i) => n - from[i]));
const sessionId = () =>
  "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () =>
    Math.floor(rand() * 16).toString(16),
  );

const EYE_HEIGHT = 1.8;
const WALK_SPEED = 3; // units per second
const STEP_MS = 200;
const ENTRANCE = [0, -24];

/** Where a visitor stands to look at each exhibit, by the pedestal it stands on. */
const EXHIBITS = {
  car: { pedestal: "pedestal-4", views: [[2, -5], [-2, -3], [6, -2]] },
  fox: { pedestal: "pedestal-3", views: [[14.5, -18.5], [15, -11], [18, -9]] },
  sofa: { pedestal: "pedestal-2", views: [[-14, -19], [-13.5, -13], [-18, -10.5]] },
};
/** The way round the dividing walls between two exhibits. */
const PASSAGES = {
  "car>fox": [[8, -21.5]],
  "fox>car": [[13, -20.5], [8, -21.5]],
  "car>sofa": [[-8, -20]],
  "sofa>car": [[-8, -20]],
  "fox>sofa": [[13, -20.5], [8, -21.5], [-8, -20]],
  "sofa>fox": [[-8, -20], [8, -21.5]],
};
/** From the car through the back of the room to the sofa. */
const BACK_ROOM = [[6, 5], [2.5, 8], [0, 18], [-4, 22], [-11, 22], [-14, 17], [-14, 6], [-14, -6]];

/** The exhibits, with the meshes that stand on each one's pedestal. */
function findExhibits(meshes) {
  return Object.fromEntries(
    Object.entries(EXHIBITS).map(([id, { pedestal, views }]) => {
      const base = meshes.find((m) => m.name === pedestal)?.aabb;
      if (!base) throw new Error(`the ${SCENE} scene has no "${pedestal}"`);
      const x = (base[0] + base[3]) / 2;
      const z = (base[2] + base[5]) / 2;
      const parts = meshes.filter(({ name, aabb }) => {
        const away = Math.hypot((aabb[0] + aabb[3]) / 2 - x, (aabb[2] + aabb[5]) / 2 - z);
        return name && aabb[1] > 0.8 && away < 2.5;
      });
      if (parts.length === 0) throw new Error(`nothing stands on "${pedestal}"`);
      return [id, { views, parts }];
    }),
  );
}

/** The first mesh a ray meets, by its bounding box. */
function raycast(meshes, origin, dir) {
  let nearest = null;
  for (const { name, aabb } of meshes) {
    let enter = 0;
    let leave = Infinity;
    for (let i = 0; i < 3; i++) {
      const a = (aabb[i] - origin[i]) / (dir[i] || 1e-9);
      const b = (aabb[i + 3] - origin[i]) / (dir[i] || 1e-9);
      enter = Math.max(enter, Math.min(a, b));
      leave = Math.min(leave, Math.max(a, b));
    }
    if (enter > leave || enter === 0 || (nearest && nearest.distance <= enter)) continue;
    nearest = { name, distance: enter };
  }
  return (
    nearest && {
      hitMesh: nearest.name,
      hitPoint: origin.map((n, i) => n + dir[i] * nearest.distance),
    }
  );
}

/** A point on a smooth curve from b to c (Catmull-Rom). */
const curve = (a, b, c, d, t) =>
  b.map(
    (_, i) =>
      0.5 *
      (2 * b[i] +
        (c[i] - a[i]) * t +
        (2 * a[i] - 5 * b[i] + 4 * c[i] - d[i]) * t * t +
        (3 * b[i] - a[i] - 3 * c[i] + d[i]) * t * t * t),
  );

/** Collects one session's events; `at` is its clock. */
function startSession(start, sceneId, cameraType) {
  const id = sessionId();
  const events = [];
  const session = {
    id,
    start,
    at: start,
    events,
    add(type, fields = {}) {
      events.push({
        type,
        projectId: "demo",
        sessionId: id,
        sdkVersion: "0.0.0-sample",
        sceneId,
        ts: Math.round(session.at),
        ...fields,
      });
    },
    end() {
      // Ended sessions leave the live roster, so the replay opens as a recording.
      session.add("session_end", { durationMs: session.at - start, reason: "unload" });
      return session;
    },
  };
  session.add("session_start", { scene: { cameraType } });
  return session;
}

/** A first-person visit to the gallery: walk between the exhibits, look, click. */
function walkingVisit(start, scene, exhibits, tour, { backRoom = false } = {}) {
  const session = startSession(start, SCENE, "free");
  const stops = [{ at: ENTRANCE }];
  tour.forEach((id, i) => {
    const previous = tour[i - 1];
    if (previous) {
      const way = backRoom && previous === "car" && id === "sofa" ? BACK_ROOM : null;
      for (const at of way ?? PASSAGES[`${previous}>${id}`]) stops.push({ at });
    }
    for (const at of exhibits[id].views) {
      stops.push({ at: at.map((n) => n + between(-0.4, 0.4)), exhibit: exhibits[id] });
    }
  });

  let look = [0, 0, 1];
  let steps = 0;
  const clicks = [];
  /** One camera sample, turning smoothly towards `aim`. */
  const sample = (position, aim, pointerEvery) => {
    look = normalize(look.map((n, i) => n + (aim[i] - n) * 0.35));
    session.add("camera_sample", { position, direction: look, fov: 0.8 });
    if (steps++ % pointerEvery === 0) {
      const hit = raycast(scene, position, look);
      session.add("pointer_move", { screen: [0.5, 0.5], ...hit });
    }
    session.at += STEP_MS;
  };

  for (let i = 0; i < stops.length; i++) {
    const { at, exhibit } = stops[i];
    if (exhibit) {
      const position = [at[0], EYE_HEIGHT, at[1]];
      const lookAt = () => {
        const { aabb } = pick(exhibit.parts);
        const inside = (k) => aabb[k] + (aabb[k + 3] - aabb[k]) * between(0.15, 0.85);
        return direction(position, [inside(0), inside(1), inside(2)]);
      };
      session.add("camera_gesture", { kind: "orbit", durationMs: between(500, 1800) });
      const looks = 2 + Math.floor(rand() * 3);
      for (let n = 0; n < looks; n++) {
        const aim = lookAt();
        for (let k = 0; k < 6; k++) sample(position, aim, 1);
        if (rand() > 0.7) continue;
        look = aim;
        const hit = raycast(scene, position, look);
        if (!hit) continue;
        clicks.push(session.at - start);
        session.add("pointer_click", { screen: [0.5, 0.5], button: 0, ...hit });
        if (exhibit.parts.some((part) => part.name === hit.hitMesh)) {
          session.add("mesh_interaction", {
            mesh: hit.hitMesh,
            kind: "pick",
            point: hit.hitPoint,
          });
        }
      }
    }
    const next = stops[i + 1];
    if (!next) break;
    const before = stops[i - 1]?.at ?? at;
    const after = stops[i + 2]?.at ?? next.at;
    const ms = (Math.hypot(next.at[0] - at[0], next.at[1] - at[1]) / WALK_SPEED) * 1000;
    if (rand() < 0.6) session.add("camera_gesture", { kind: "fly", durationMs: ms });
    const count = Math.max(2, Math.round(ms / STEP_MS));
    for (let k = 1; k <= count; k++) {
      const [x, z] = curve(before, at, next.at, after, k / count);
      const [aheadX, aheadZ] = curve(before, at, next.at, after, k / count + 0.05);
      const aim = normalize([aheadX - x, -0.02, aheadZ - z]);
      sample([x, EYE_HEIGHT, z], aim, 8);
    }
  }
  return Object.assign(session.end(), { clicks });
}

/** The gallery's NPC, walking its loop during a visit. */
function addPatrol(session) {
  const corners = [[-14, -14], [14, -14], [14, 14], [-14, 14]];
  const side = 28;
  const end = session.at;
  for (session.at = session.start; session.at < end; session.at += STEP_MS) {
    const along = ((session.at - session.start) / 1000) * 2.2;
    const leg = Math.floor(along / side);
    const t = (along % side) / side;
    const [from, to] = [corners[leg % 4], corners[(leg + 1) % 4]];
    const turn = Math.atan2(to[0] - from[0], to[1] - from[1]) / 2;
    session.add("node_transform", {
      nodeId: "npc",
      position: [from[0] + (to[0] - from[0]) * t, 0, from[1] + (to[1] - from[1]) * t],
      rotation: [0, Math.sin(turn), 0, Math.cos(turn)],
    });
  }
}

/** A visit to a model in an orbit viewer: `turns` full turns, each 5° higher. */
function orbitVisit(start, turns) {
  const session = startSession(start, "showcase", "arc-rotate");
  let radius = 5;
  for (let turn = 0; turn < turns; turn++) {
    session.add("camera_gesture", { kind: "orbit", durationMs: between(600, 2600) });
    if (rand() < 0.45) {
      session.add("camera_gesture", { kind: "dolly", durationMs: between(200, 900) });
      radius = between(3, 7);
    }
    if (rand() < 0.25) {
      session.add("camera_gesture", { kind: "pan", durationMs: between(300, 1200) });
    }
    const elevation = ((turn + 0.5) * 5 + between(-1, 1) - 80) * (Math.PI / 180);
    for (let k = 0; k < 36; k++) {
      const azimuth = ((k + 0.5) * 10 + between(-3, 3)) * (Math.PI / 180);
      const view = [
        Math.cos(elevation) * Math.cos(azimuth),
        Math.sin(elevation),
        Math.cos(elevation) * Math.sin(azimuth),
      ];
      session.add("camera_sample", { position: view.map((n) => -n * radius), direction: view });
      session.at += 100;
    }
  }
  return session.end();
}

/** Every visit, all inside the dashboard's default window (the last hour). */
function sampleTraffic(proxy) {
  const now = Date.now();
  const minutesAgo = (minutes) => now - minutes * 60_000;
  const scene = proxy.meshes.filter((m) => !m.path?.split("/").includes("npc"));
  const exhibits = findExhibits(scene);

  const tours = [
    ["car"],
    ["car", "fox"],
    ["car", "sofa"],
    ["car", "fox", "sofa"],
    ["car", "sofa", "fox"],
    ["car", "fox"],
    ["car"],
    ["car", "fox", "car"],
    ["car", "sofa"],
    ["car", "fox", "sofa", "car"],
    ["car", "fox"],
    ["car", "sofa", "car"],
  ];
  const turns = [30, 28, 23, 21, 20, 19, 15, 13, 12, 11, 7, 5, 4, 3];
  const visits = [
    ...tours.map((tour, i) => walkingVisit(minutesAgo(50 - i * 3), scene, exhibits, tour)),
    ...turns.map((count, i) => orbitVisit(minutesAgo(48.5 - i * 2.5), count)),
  ];
  // The visit shown in the replay and as the walked path.
  const featured = walkingVisit(minutesAgo(8), scene, exhibits, ["car", "sofa", "fox"], {
    backRoom: true,
  });
  addPatrol(featured);
  return { featured, events: [...visits, featured].flatMap((visit) => visit.events) };
}

// --- The demo -----------------------------------------------------------------

/** Open the demo once its server answers. */
async function openDemo(page) {
  for (let attempt = 1; ; attempt++) {
    try {
      await page.goto(DEMO_URL);
      break;
    } catch (err) {
      if (attempt === 30) {
        throw new Error(`no demo at ${DEMO_URL}: start its preview first`, { cause: err });
      }
      await page.waitForTimeout(1000);
    }
  }
  await page.getByRole("button", { name: "Prepare demo" }).click();
  await page.locator("iframe[title='Uptimizr dashboard']").waitFor({ timeout: TIMEOUT });
}

/** The scene's geometry, as the playground registers it when it has loaded. */
async function sceneProxy(page) {
  const deadline = Date.now() + TIMEOUT;
  while (Date.now() < deadline) {
    const proxy = await page.evaluate(
      async ([scene, key]) => {
        const res = await fetch(`/api/v1/scenes/${scene}/representation`, {
          headers: { "x-api-key": key },
        });
        return res.ok ? (await res.json()).proxy : null;
      },
      [SCENE, API_KEY],
    );
    if (proxy) return proxy;
    await page.waitForTimeout(1000);
  }
  throw new Error(`the playground never registered its ${SCENE} scene`);
}

async function send(page, events) {
  for (let i = 0; i < events.length; i += 500) {
    const result = await page.evaluate(
      async (batch) => {
        const res = await fetch("/api/v1/collect", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ events: batch }),
        });
        return { status: res.status, ...(await res.json()) };
      },
      events.slice(i, i + 500),
    );
    if (result.status >= 300 || result.rejected !== 0) {
      throw new Error(`the demo refused sample events: ${JSON.stringify(result)}`);
    }
  }
}

const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 2,
    locale: "en-GB",
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(TIMEOUT);
  await context.addInitScript((scene) => {
    try {
      localStorage.setItem("uptimizr.demo.guide.enabled", "false");
      localStorage.setItem("uptimizr.playground.scene", scene);
    } catch {
      return; // a blank frame has no storage
    }
    // The playground is here for its scene. Its own idle visit is not sample traffic.
    if (!location.pathname.startsWith("/playground/")) return;
    const original = window.fetch;
    window.fetch = (input, init) =>
      String(input?.url ?? input).includes("/api/v1/collect")
        ? Promise.resolve(Response.json({ accepted: 0, rejected: 0 }))
        : original(input, init);
    navigator.sendBeacon = () => true;
  }, SCENE);

  // This page holds the demo's database, so it stays open throughout.
  const host = await context.newPage();
  await openDemo(host);
  const proxy = await sceneProxy(host);
  await host.evaluate(() => document.querySelectorAll("iframe").forEach((frame) => frame.remove()));
  const { featured, events } = sampleTraffic(proxy);
  await send(host, events);
  console.log(`sent ${events.length} sample events`);

  const dashboard = await context.newPage();
  mkdirSync(OUT, { recursive: true });

  /** Screenshot one panel at a page width, once `filled` shows that it has data. */
  async function capture(file, title, width, filled) {
    await dashboard.setViewportSize({ width, height: 1100 });
    const panel = dashboard
      .locator("section", { has: dashboard.getByRole("heading", { name: title, exact: true }) })
      .first();
    await panel.scrollIntoViewIfNeeded();
    await filled(panel);
    await dashboard.mouse.move(0, 0);
    await dashboard.waitForTimeout(2500); // let a resized canvas draw again
    await panel.screenshot({ path: resolve(OUT, `${file}.png`) });
    console.log(`captured ${file}`);
  }

  await dashboard.goto(`${DEMO_URL}/dashboard/index.html`);
  await capture("view-coverage", "View coverage", 480, (panel) =>
    panel.getByText("75–100%").waitFor(),
  );
  await capture("navigation-mix", "Navigation-style mix", 480, (panel) =>
    panel.getByText("Orbit", { exact: true }).waitFor(),
  );
  await capture("top-meshes", "Top meshes", 480, (panel) =>
    panel.getByRole("listitem").first().waitFor(),
  );
  // Wider than the others: any narrower, and its legend covers a hotspot. Phones show only
  // the room, cut out by position in oss/apps/web/src/components/Screenshots.astro.
  await capture("world-heatmap", "World heatmap (3D)", 720, (panel) =>
    panel.getByText("Pointer-hit density", { exact: true }).waitFor(),
  );

  // A panel loads when it is scrolled into view, the sessions table included.
  await dashboard.getByRole("heading", { name: "Sessions", exact: true }).scrollIntoViewIfNeeded();
  await dashboard.getByText(featured.id.slice(0, 12), { exact: true }).first().click();
  await capture("session-replay", "Session replay (birdview timeline)", 560, async (panel) => {
    // The mesh labels would cover the small picture.
    await panel.getByRole("button", { name: "Hide labels" }).click();
    // Pause just after a click late in the visit, while its ray still shows.
    const moment = featured.clicks[Math.floor(featured.clicks.length * 0.7)] + 300;
    const playhead = panel.locator("input[type=range]");
    await playhead.fill(String(Math.round(moment / 50) * 50));
    await playhead.blur();
  });
  await capture("walked-path", "Walked path", 480, async (panel) => {
    await panel.getByText(/Level route/).waitFor();
  });
} finally {
  await browser.close();
}
