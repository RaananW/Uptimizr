import { afterEach, describe, expect, it, vi } from "vitest";
import { allMetrics } from "@uptimizr/metrics";
import { LIMITS } from "@uptimizr/schema";
import { CollectorApi, ossPanelCatalog, toQueryParams } from "../index";
import type { FilterState, PanelDataContext, PanelDefinition } from "../index";

// The collector refuses a `limit` above its route's cap with a 400, which fails
// the whole panel. No other test here notices, because they stub the client. So
// this one runs every catalog panel's `load` through the real `CollectorApi`,
// records the requests, and checks each `limit` against the metric registry.
// The collector's `registryRoutes.test.ts` holds the other half of the contract:
// every route accepts a `limit` up to its registry `maxRows`.

/** Caps of the routes a panel reads that aren't metrics, so have no registry entry. */
const CAPS_OUTSIDE_THE_REGISTRY: Record<string, number> = {
  "/api/v1/annotations": 500, // collector-server/src/routes/metadata.ts
  "/api/v1/subscriptions/:id/events": LIMITS.maxSubscriptionEvents,
};

const caps: { pattern: RegExp; maxRows: number }[] = [
  ...allMetrics().flatMap((metric) =>
    metric.endpoint ? [[metric.endpoint.path, metric.limits.maxRows] as const] : [],
  ),
  ...Object.entries(CAPS_OUTSIDE_THE_REGISTRY),
].map(([path, maxRows]) => ({
  pattern: new RegExp(`^${path.replace(/:[^/]+/g, "[^/]+")}$`),
  maxRows,
}));

/** Answers that lead a panel on to its follow-up request; every other route is empty. */
const RESPONSES: Record<string, unknown> = {
  "/api/v1/subscriptions": [{ id: "sub-1", lastFiredAt: "2026-01-01T00:00:00Z" }],
  "/api/v1/meshes/trend": [{ mesh: "box", bucket: 1_700_000_000_000, count: 1 }],
};

/** Every setting at its largest, since a setting can feed the `limit`. */
function largestSettings(panel: PanelDefinition<unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(panel.settings ?? {}).map(([key, spec]) => [
      key,
      spec.type === "number" ? (spec.max ?? spec.default) : spec.default,
    ]),
  );
}

/** Load a panel on every surface and range, and return the URLs it asked for. */
async function requestsOf(panel: PanelDefinition<unknown>): Promise<URL[]> {
  const urls: URL[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: URL) => {
      urls.push(input);
      return { ok: true, status: 200, json: async () => RESPONSES[input.pathname] ?? [] };
    }),
  );
  for (const surface of ["overview", "session"] as const) {
    for (const window of ["24h", "all"] as const) {
      const filters: FilterState = { window, scene: "lobby" };
      await panel.load?.({
        api: new CollectorApi("http://localhost:4318", "k"),
        params: toQueryParams(filters),
        filters,
        surface,
        sessionId: surface === "session" ? "s1" : undefined,
        settings: largestSettings(panel),
        capabilities: { hasFirstPerson: true },
        signal: new AbortController().signal,
      } as unknown as PanelDataContext);
    }
  }
  return urls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("panel limits stay within what the collector accepts", () => {
  const panels = ossPanelCatalog.filter((panel) => panel.load);

  it.each(panels.map((panel) => [panel.id, panel] as const))("%s", async (_id, panel) => {
    const urls = await requestsOf(panel);
    expect(urls.length, "the panel made no request, so nothing was checked").toBeGreaterThan(0);
    for (const url of urls) {
      const limit = url.searchParams.get("limit");
      if (limit == null) continue;
      const cap = caps.find(({ pattern }) => pattern.test(url.pathname));
      expect(cap, `no known row cap for ${url.pathname}`).toBeDefined();
      expect(Number(limit), `limit of ${url.pathname}`).toBeLessThanOrEqual(cap!.maxRows);
    }
  });

  // Collectors released before the trend route's cap rose to 2000 refuse more than 1000.
  it("keeps the leaderboard within what older collectors accept", async () => {
    const leaderboard = panels.find((panel) => panel.id === "mesh-leaderboard")!;
    const urls = await requestsOf(leaderboard);
    for (const path of ["/api/v1/meshes/sources", "/api/v1/meshes/trend"]) {
      const limits = urls
        .filter((url) => url.pathname === path)
        .map((url) => Number(url.searchParams.get("limit")));
      expect(limits.length, path).toBeGreaterThan(0);
      expect(Math.min(...limits), `${path} without a limit`).toBeGreaterThan(0);
      expect(Math.max(...limits), path).toBeLessThanOrEqual(1000);
    }
  });
});
