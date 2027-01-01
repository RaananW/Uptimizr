/**
 * Shared helpers for the capture → collector → DB e2e specs. They drive the
 * consolidated playground (one Vite origin, `?engine=<id>`) through every
 * interaction we can synthesize from a headless browser, then read the stored
 * timeline back from the collector to assert each event type survived the full
 * browser → SDK → collector → DuckDB round trip.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { API_KEY, COLLECTOR_URL } from "../constants.js";

/** A loose view of the stored `AnyEvent` envelope the specs assert on. */
export interface CapturedEvent {
  type: string;
  sessionId: string;
  sceneId?: string;
  source?: string;
  ts: number;
  connector?: { worldFrame?: string };
  aspect?: number;
  triangles?: number;
}

/**
 * Enable every capture toggle for an engine before the page boots. The shell
 * reads each engine's capture config from `localStorage` at init time, so this
 * must run via `page.addInitScript` *before* `page.goto`. Unknown keys are
 * ignored by the shell, so a superset is safe across engines.
 */
export async function enableAllCapture(page: Page, engineId: string): Promise<void> {
  const config: Record<string, boolean> = {
    camera: true,
    pointerMove: true,
    clicks: true,
    buttons: true,
    meshPicks: true,
    perf: true,
    contextLoss: true,
    compileStall: true,
    meshVisibility: true,
    hoverDwell: true,
    resourceSample: true,
    keyboard: true,
  };
  await page.addInitScript(
    ([id, cfg]) => {
      try {
        localStorage.setItem(`uptimizr.playground.${id}.capture`, JSON.stringify(cfg));
      } catch {
        /* ignore storage failure */
      }
    },
    [engineId, config] as const,
  );
}

/**
 * For specs that run in both Playwright projects. Babylon Lite needs WebGPU, so it runs only in
 * `chromium-webgpu`, and the other engines only in `chromium`. WebGPU renders in software there, so Lite gets a
 * smaller page, fewer frames and twice the time. Call it after `test.setTimeout()`.
 */
export async function matchProject(page: Page, engineId: string): Promise<void> {
  const { project, timeout } = test.info();
  const isLite = engineId === "babylon-lite";
  test.skip(
    isLite !== (project.name === "chromium-webgpu"),
    "Runs in the other Playwright project.",
  );
  if (!isLite) return;
  test.setTimeout(2 * timeout);
  await page.setViewportSize({ width: 800, height: 600 });
  await limitFrames(page, engineId);
}

/**
 * Caps a Babylon Lite page at 20 frames per second. Software rendering takes every core it gets, and on a CI
 * runner that leaves the collector and the dev server without any: a request then takes up to a minute.
 * Call it before the page loads.
 */
export async function limitFrames(page: Page, engineId: string): Promise<void> {
  if (engineId !== "babylon-lite") return;
  await page.addInitScript(() => {
    const request = window.requestAnimationFrame.bind(window);
    const frames = new Map<number, number>(); // by timer, the frame it has asked for
    window.requestAnimationFrame = (callback) => {
      const id = window.setTimeout(() => {
        frames.set(
          id,
          request((now) => {
            frames.delete(id);
            callback(now);
          }),
        );
      }, 50);
      return id;
    };
    const cancel = window.cancelAnimationFrame.bind(window);
    window.cancelAnimationFrame = (id) => {
      window.clearTimeout(id);
      const frame = frames.get(id);
      if (frame !== undefined) cancel(frame);
      frames.delete(id);
    };
  });
}

/** Boot the playground for an engine and return its stamped session id. */
export async function bootEngine(
  page: Page,
  engineId: string,
  sceneId?: string,
  offload?: "main" | "worker",
): Promise<string> {
  // `e2e=1` exposes `window.__playgroundTest` (camera control for specs); nothing else reads it.
  const params = new URLSearchParams({ engine: engineId, e2e: "1" });
  if (sceneId) params.set("scene", sceneId);
  if (offload) params.set("offload", offload);
  await page.goto(`/?${params.toString()}`);
  // Collector reachable (the panel's /health ping flips the dot green).
  await expect(page.locator("#connDot")).toHaveClass(/ok/);
  // The session id is stamped synchronously once the connector starts.
  await expect(page.locator("#sessionId")).not.toHaveText("…");
  const sessionId = (await page.locator("#sessionId").textContent())?.trim();
  expect(sessionId, "session id should be stamped").toBeTruthy();
  return sessionId as string;
}

/** Absolute client coordinates for a fractional point inside the viewport. */
function viewportPoint(page: Page, fx: number, fy: number): { x: number; y: number } {
  const { width, height } = page.viewportSize() ?? { width: 1280, height: 720 };
  return { x: Math.round(width * fx), y: Math.round(height * fy) };
}

/**
 * Expand the controls side panel if it is collapsed. The scene-switch buttons
 * (`#sceneLobby` / `#sceneGallery`) live inside `#panel`, which boots collapsed
 * (every signal is captured automatically), so a test that drives a scene change
 * must open it first — exactly as a user would via the topbar "Controls" button.
 */
export async function openControls(page: Page): Promise<void> {
  const panel = page.locator("#panel");
  if (await panel.evaluate((el) => el.classList.contains("collapsed"))) {
    await page.locator("#panelToggle").click();
  }
  await expect(panel).not.toHaveClass(/\bcollapsed\b/);
}

/**
 * Drive the full interaction set against the 3D canvas:
 * pointer move, a center mesh pick (mesh_interaction + custom), discrete
 * down/up/click, an orbit drag (camera_gesture), a wheel, a scene switch
 * (scene_change), a viewport resize, and — when `keyboard` — key presses
 * (input_action). Returns nothing; assertions read the stored timeline back.
 */
export async function driveInteractions(
  page: Page,
  opts: { keyboard?: boolean } = {},
): Promise<void> {
  const mouse = page.mouse;

  // 1) Pointer move across the lower canvas (away from the top-left info panel).
  const a = viewportPoint(page, 0.55, 0.68);
  const b = viewportPoint(page, 0.7, 0.74);
  await mouse.move(a.x, a.y, { steps: 8 });
  await mouse.move(b.x, b.y, { steps: 8 });

  // 2) Mesh pick at canvas center → mesh_interaction + a `box_picked` custom event.
  const center = viewportPoint(page, 0.5, 0.52);
  await mouse.move(center.x, center.y, { steps: 4 });
  await mouse.click(center.x, center.y);

  // 3) Discrete pointer down/up (off-center, to bracket button capture).
  await mouse.move(b.x, b.y, { steps: 4 });
  await mouse.down();
  await mouse.up();

  // 4) Orbit drag → a camera_gesture (down → several moves → up, camera moves).
  await mouse.move(a.x, a.y, { steps: 2 });
  await mouse.down();
  for (let i = 1; i <= 6; i += 1) {
    await mouse.move(a.x + i * 22, a.y + i * 6, { steps: 2 });
  }
  await mouse.up();

  // 5) Wheel (dolly/zoom + extra camera samples).
  await mouse.move(center.x, center.y);
  await mouse.wheel(0, -240);
  await mouse.wheel(0, 180);

  // 6) Scene/area switch (ADR 0010) → scene_change; later events carry "gallery".
  // The scene buttons live in the controls panel, which boots collapsed.
  await openControls(page);
  await page.locator("#sceneGallery").click();
  await expect(page.locator("#currentScene")).toHaveText("gallery");

  // 7) Keyboard demo bindings (Babylon) → input_action.
  if (opts.keyboard) {
    // Focus the canvas via a real pointer click at its center. A `locator.click`
    // near the top-left corner is intercepted by the always-on `#topbar`
    // overlay; `mouse.click` dispatches at absolute coords (like the steps
    // above) and still sets DOM focus on the `tabindex`-enabled canvas.
    await mouse.click(center.x, center.y);
    await page.keyboard.press("n");
    await page.keyboard.press("Space");
    await page.keyboard.press("n");
  }

  // 8) Viewport resize → viewport_resize.
  const vp = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.setViewportSize({ width: vp.width - 80, height: vp.height - 60 });
  await page.setViewportSize(vp);
}

/**
 * Emulate a GPU context loss + restore on the engine's WebGL canvas via the
 * `WEBGL_lose_context` extension — the closest a headless browser gets to a real
 * "GL error". Drives `context_lost` (and, when the engine re-acquires, a
 * `context_restored`). No-op-safe: returns whether the extension was available.
 */
export async function loseAndRestoreContext(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    const canvas = document.getElementById("renderCanvas");
    if (!(canvas instanceof HTMLCanvasElement)) return false;
    const gl =
      canvas.getContext("webgl2") ?? (canvas.getContext("webgl") as WebGLRenderingContext | null);
    if (!gl) return false;
    const ext = gl.getExtension("WEBGL_lose_context");
    if (!ext) return false;
    ext.loseContext();
    await new Promise((r) => setTimeout(r, 150));
    try {
      ext.restoreContext();
    } catch {
      /* some engines re-create the context themselves */
    }
    await new Promise((r) => setTimeout(r, 150));
    return true;
  });
}

/** Read the stored, ordered timeline for a session from the collector. */
export async function readSessionEvents(
  request: APIRequestContext,
  sessionId: string,
  apiKey: string = API_KEY,
): Promise<CapturedEvent[]> {
  // The collector enforces a per-client read rate limit; under a busy serial run
  // (dashboard query waves + sibling specs) a burst can 429 transiently. Honour the
  // limiter's retry window and back off rather than failing the round trip outright.
  for (let attempt = 0; ; attempt++) {
    const res = await request.get(`${COLLECTOR_URL}/api/v1/sessions/${sessionId}/events`, {
      headers: { "x-api-key": apiKey },
    });
    if (res.status() === 429 && attempt < 5) {
      const retryAfter = Number(res.headers()["retry-after"]);
      await new Promise((r) =>
        setTimeout(r, Number.isFinite(retryAfter) ? retryAfter * 1000 : 2000),
      );
      continue;
    }
    expect(
      res.ok(),
      `events read for ${sessionId} should succeed (got ${res.status()}: ${await res.text()})`,
    ).toBeTruthy();
    return (await res.json()) as CapturedEvent[];
  }
}

/**
 * Poll the stored timeline until every `required` event type has appeared (the
 * SDK auto-flushes on an interval, so the round trip is eventually-consistent).
 * Returns the full set of captured types once satisfied, or throws on timeout.
 */
export async function waitForEventTypes(
  request: APIRequestContext,
  sessionId: string,
  required: readonly string[],
  timeoutMs = 20_000,
): Promise<Set<string>> {
  const deadline = Date.now() + timeoutMs;
  let seen = new Set<string>();
  for (;;) {
    const events = await readSessionEvents(request, sessionId);
    seen = new Set(events.map((e) => e.type));
    if (required.every((t) => seen.has(t))) return seen;
    if (Date.now() > deadline) {
      const missing = required.filter((t) => !seen.has(t));
      // Diagnostics for #263: per-type counts plus the ordered tail of the stored
      // timeline, so a missing type can be placed against what did arrive.
      const counts = new Map<string, number>();
      for (const e of events) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
      const countText = [...counts.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([t, n]) => `${t}×${n}`)
        .join(", ");
      const first = events[0]?.ts ?? 0;
      const tail = events
        .slice(-40)
        .map((e) => `${e.type}@+${e.ts - first}ms${e.sceneId ? `[${e.sceneId}]` : ""}`)
        .join(" ");
      throw new Error(
        `timed out waiting for event types [${missing.join(", ")}] in session ${sessionId}; ` +
          `saw [${[...seen].sort().join(", ")}]\n  counts: ${countText}\n  ` +
          `timeline tail (${events.length} events): ${tail}`,
      );
    }
    await new Promise((r) => setTimeout(r, 750));
  }
}
