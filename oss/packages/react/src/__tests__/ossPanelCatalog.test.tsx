import { describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement } from "react";
import {
  CollectorApi,
  ossPanelCatalog,
  topMeshesPanel,
  meshLeaderboardPanel,
  blindSpotsPanel,
  variantLeaderboardPanel,
  pointerHeatmapPanel,
  meshUvHeatmapPanel,
  cameraDomePanel,
  viewCoveragePanel,
  floorPlanPanel,
  desireLinesPanel,
  walkedPathPanel,
  meshKindsPanel,
  reachabilityPanel,
  inputModalityPanel,
  renderScalePanel,
  perfDistributionPanel,
  perfChurnPanel,
  placementFunnelPanel,
  worldHeatmapPanel,
  perfHeatmapPanel,
  errorHeatmapPanel,
  boundaryHeatmapPanel,
  navigationMixPanel,
  xrLocomotionComfortPanel,
  boundaryContactsPanel,
  trackingQualityPanel,
  sceneRetentionPanel,
  backtrackPanel,
  deadZonePanel,
  flowPanel,
  divergencePanel,
  loadBounceFunnelPanel,
  livePresencePanel,
  sessionReplayPanel,
  eventVolumePanel,
  sceneHealthPanel,
  engineDiagnosticsPanel,
  renderingTechnologyPanel,
  sceneTraversalPanel,
  perfSummaryPanel,
  frameTimePanel,
  jankPanel,
  perfByDevicePanel,
  perfByScenePanel,
  stabilityPanel,
  resourceFootprintPanel,
  inputSourcesPanel,
  viewDirectionPanel,
  gazeHeatmapPanel,
  clickRaysPanel,
  sessionsPanel,
  // --- significance / scene health (#307) ---
  sceneHealthScorePanel,
  subscriptionsPanel,
} from "../index";
import type { PanelContext, PanelDataContext, PanelDefinition } from "../index";

/** The Babylon-backed panels — their views must be code-split (React.lazy). */
const PANEL_3D_IDS = new Set([
  "camera-dome-3d",
  "world-heatmap-3d",
  "perf-heatmap-3d",
  "error-heatmap-3d",
  "boundary-heatmap-3d",
  "flow-sankey-3d", // gitleaks:allow — panel id, not a secret
  "gaze-click-divergence-3d",
  "session-replay",
  "gaze-heatmap-3d",
  "click-rays-3d",
]);

/** React tags a `React.lazy(...)` component with this internal symbol. */
const REACT_LAZY = Symbol.for("react.lazy");

/**
 * A permissive context/data pair that satisfies every panel's `render` (which
 * only *constructs* elements — child components are never invoked here, so no
 * network or Babylon code runs).
 */
const ctx = {
  settings: { bins: 36, cellSize: 0.5, maxLinks: 80, limit: 25 },
  baseUrl: "http://localhost:4318",
  apiKey: "k",
  sessionId: "session-1",
  filters: { window: "1h" },
  capabilities: { hasFirstPerson: false },
  live: {
    presence: null,
    enabled: false,
    status: "idle",
    subscribe: () => () => {},
  },
  actions: { selectSession: () => {}, setTimeRange: () => {}, setFilters: () => {} },
} as unknown as PanelContext;

const data = {
  sources: [],
  trend: [],
  actions: [],
  coverage: [],
  proxyMeshes: [],
  distribution: {},
  sessions: 0,
  histogram: [],
  voxels: [],
  totals: { cells: 0, hits: 0 },
  links: [],
  flowQuery: {},
  gaze: [],
  click: [],
};

function renderPanel(panel: PanelDefinition<unknown>): ReactElement {
  const el = panel.render({ data, ctx } as unknown as PanelDataContext<unknown>);
  expect(isValidElement(el)).toBe(true);
  return el as ReactElement;
}

describe("ossPanelCatalog (ADR 0036 / ADR 0047)", () => {
  it("exposes the complete OSS panel set", () => {
    expect(ossPanelCatalog).toHaveLength(53);
  });

  it("every entry is a valid PanelDefinition with a unique id", () => {
    const ids = new Set<string>();
    for (const panel of ossPanelCatalog) {
      expect(typeof panel.id).toBe("string");
      expect(panel.id.length).toBeGreaterThan(0);
      expect(typeof panel.title).toBe("string");
      expect(panel.title.length).toBeGreaterThan(0);
      // `load` is optional: self-fetching panels (live presence, session replay)
      // omit it and drive their own data in `render`.
      if (panel.load !== undefined) expect(typeof panel.load).toBe("function");
      expect(typeof panel.render).toBe("function");
      expect(ids.has(panel.id), `duplicate panel id: ${panel.id}`).toBe(false);
      ids.add(panel.id);
    }
    expect(ids.size).toBe(ossPanelCatalog.length);
  });

  it("re-exports every panel individually and includes it in the catalog", () => {
    const individual = [
      topMeshesPanel,
      meshLeaderboardPanel,
      blindSpotsPanel,
      variantLeaderboardPanel,
      pointerHeatmapPanel,
      meshUvHeatmapPanel,
      cameraDomePanel,
      viewCoveragePanel,
      floorPlanPanel,
      desireLinesPanel,
      walkedPathPanel,
      meshKindsPanel,
      reachabilityPanel,
      inputModalityPanel,
      renderScalePanel,
      perfDistributionPanel,
      perfChurnPanel,
      placementFunnelPanel,
      worldHeatmapPanel,
      perfHeatmapPanel,
      errorHeatmapPanel,
      boundaryHeatmapPanel,
      navigationMixPanel,
      xrLocomotionComfortPanel,
      boundaryContactsPanel,
      trackingQualityPanel,
      sceneRetentionPanel,
      backtrackPanel,
      deadZonePanel,
      flowPanel,
      divergencePanel,
      loadBounceFunnelPanel,
      livePresencePanel,
      sessionReplayPanel,
      eventVolumePanel,
      sceneHealthPanel,
      engineDiagnosticsPanel,
      renderingTechnologyPanel,
      // --- significance / scene health (#307) ---
      sceneHealthScorePanel,
      sceneTraversalPanel,
      perfSummaryPanel,
      frameTimePanel,
      jankPanel,
      perfByDevicePanel,
      perfByScenePanel,
      stabilityPanel,
      resourceFootprintPanel,
      inputSourcesPanel,
      viewDirectionPanel,
      gazeHeatmapPanel,
      clickRaysPanel,
      sessionsPanel,
      subscriptionsPanel,
    ];
    for (const panel of individual) {
      expect(ossPanelCatalog).toContain(panel);
    }
    // No stragglers: the catalog is exactly the individually exported panels.
    expect(individual).toHaveLength(ossPanelCatalog.length);
  });

  it("the 3D panels render behind React.lazy — Babylon is never imported at module-eval", () => {
    // Importing this module (and its barrel) must not pull in @babylonjs/*: the
    // 3D views are only reachable through `React.lazy`, so their (heavy) modules
    // — and Babylon — load only when a 3D panel actually mounts, not here.
    const threeD = ossPanelCatalog.filter((p) => PANEL_3D_IDS.has(p.id));
    expect(threeD).toHaveLength(PANEL_3D_IDS.size);

    for (const panel of threeD) {
      const el = renderPanel(panel);
      // The catalog wraps the lazy view in a <Suspense> boundary; the boundary's
      // child is the `React.lazy(...)` component (deferred import).
      const lazyChild = (el.props as { children?: ReactElement }).children;
      expect(isValidElement(lazyChild)).toBe(true);
      const lazyType = (lazyChild as ReactElement).type as { $$typeof?: symbol };
      expect(lazyType.$$typeof).toBe(REACT_LAZY);
    }
  });

  it("the 2D panels render their view directly (no lazy boundary)", () => {
    const twoD = ossPanelCatalog.filter((p) => !PANEL_3D_IDS.has(p.id));
    for (const panel of twoD) {
      const el = renderPanel(panel);
      // A 2D panel's render returns the view component element directly, so its
      // type is a plain function component — not a React.lazy wrapper.
      const type = el.type as { $$typeof?: symbol };
      expect(typeof el.type).toBe("function");
      expect(type.$$typeof).not.toBe(REACT_LAZY);
    }
  });

  it("every read a panel's load starts is cancelled with ctx.signal (#408)", async () => {
    // Every request stays open, so a load is caught on its first read(s). A
    // load that awaits one read before the next is followed by the second pass.
    const pending: Array<{ url: string; signal: AbortSignal; answer: () => void }> = [];
    vi.stubGlobal("fetch", (url: URL, init: RequestInit) => {
      const signal = init.signal!;
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
        // One row that satisfies the loads that read an id off the first result.
        const body = [{ id: "sub-1", scene_id: "s", started_at: "2026-01-01T00:00:00Z" }];
        const answer = () => resolve({ ok: true, status: 200, json: async () => body });
        pending.push({ url: url.pathname, signal, answer });
      });
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    try {
      for (const panel of ossPanelCatalog) {
        if (!panel.load) continue;
        for (const answerFirst of [false, true]) {
          pending.length = 0;
          const controller = new AbortController();
          const run = panel.load({
            ...ctx,
            surface: panel.surfaces?.[0] ?? "overview",
            params: {},
            filters: { window: "all" },
            api: new CollectorApi("http://localhost:4318", "k"),
            signal: controller.signal,
          } as unknown as PanelDataContext);
          run.catch(() => {});
          await settle();
          expect(pending.length, panel.id).toBeGreaterThan(0);
          if (answerFirst) {
            for (const request of pending.splice(0)) request.answer();
            await settle();
          }
          controller.abort();
          for (const { url, signal } of pending) {
            expect(signal.aborted, `${panel.id} must pass ctx.signal to ${url}`).toBe(true);
          }
        }
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
