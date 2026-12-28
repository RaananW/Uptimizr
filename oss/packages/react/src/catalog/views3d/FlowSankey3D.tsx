"use client";

import { useMemo, useRef, useState, useEffect } from "react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import type { CollectorApi, FlowLink, QueryParams, SceneProxyMesh } from "../../api";
import {
  buildTwoStageGraph,
  voxelKey,
  type FlowStandpoint,
  type TwoStageCaps,
} from "../lib/flowGraph";
import { useStableArray } from "../lib/stableArray";
import type { HoverTip } from "../lib/sceneHover";
import type { OrbitPanelScene } from "../render/panelTypes";
import { usePanelScene } from "../render/usePanelScene";
import { ALL, sourceKey } from "./flowSankey/model";
import type { FlowSceneInputs } from "./flowSankey/types";
import { HeatLegend } from "../views/HeatLegend";
import { ZoomButtons } from "../views/ZoomButtons";

type ViewMode = "aggregate" | "twostage";
/** Walk = first-person, orbit = viewer, all = both (§7.8 slice 4, ADR 0026). */
type CameraModeChoice = "all" | "viewer" | "first-person";

const TWO_STAGE_CAPS: TwoStageCaps = { maxStandpoints: 6, maxMeshes: 10, maxRibbons: 70 };

/**
 * Aggregate gaze→mesh flow panel (design §7.5, slice 2).
 *
 * Draws top-N links from camera-direction bins (source on a direction dome)
 * toward meshes (target nodes), with tube radius/color scaled by link volume.
 * This is the no-timeline, de-cluttered counterpart to event-level rays.
 *
 * This is the panel BODY only (no chrome); {@link FlowSankey3D} wraps it in
 * panel chrome for legacy call sites. The host supplies title/subtitle/help via
 * the ADR 0036 panel contract.
 */
export function FlowSankey3DView({
  links,
  gridSize,
  proxyMeshes = [],
  maxLinks = 80,
  api,
  flowQuery,
  scope = "",
  hasFirstPerson = false,
}: {
  links: FlowLink[];
  gridSize: number;
  proxyMeshes?: SceneProxyMesh[];
  maxLinks?: number;
  /** Collector client; when set with `flowQuery` the panel refetches by camera mode (§7.8 slice 4). */
  api?: CollectorApi;
  /** Resolved base query (range/scene/source) the panel re-issues per camera mode. */
  flowQuery?: QueryParams | null;
  /** Names the filters `flowQuery` is for. It stays the same across a live refresh. */
  scope?: string;
  /** Whether the active scene(s) report first-person samples — drives walk defaulting + the hint. */
  hasFirstPerson?: boolean;
}) {
  const [meshFocus, setMeshFocus] = useState<string>(ALL);
  const [sourceFocus, setSourceFocus] = useState<string>(ALL);
  const [standpointFocus, setStandpointFocus] = useState<string>(ALL);
  const [viewMode, setViewMode] = useState<ViewMode>("aggregate");
  const [tip, setTip] = useState<HoverTip | null>(null);

  // §7.8 slice 4: camera-mode dimension. The panel can re-issue the flow query
  // scoped to walk (first-person) / orbit (viewer) / all. It owns the rows it
  // renders once it can self-fetch; otherwise it falls back to the `links` prop.
  const [cameraMode, setCameraMode] = useState<CameraModeChoice>("all");
  const [rows, setRows] = useState<FlowLink[]>(links);
  const selfFetch = Boolean(api && flowQuery);
  const flowQueryKey = useMemo(() => (flowQuery ? JSON.stringify(flowQuery) : ""), [flowQuery]);
  /** The query and the filters `rows` came from. `links` seeds them for the first query. */
  const [rowsFor, setRowsFor] = useState({ query: flowQueryKey, scope });
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  // A query for other filters is on its way. A live refresh repaints in place instead.
  const pending = selfFetch && rowsFor.query !== flowQueryKey && rowsFor.scope !== scope;
  const didDefaultMode = useRef(false);

  // Auto-default to walk once we learn the scene has first-person samples — but
  // only once, so an explicit user choice afterwards sticks (ADR 0026).
  useEffect(() => {
    if (didDefaultMode.current) return;
    if (hasFirstPerson) {
      setCameraMode("first-person");
      didDefaultMode.current = true;
    }
  }, [hasFirstPerson]);

  // Orbit (viewer) flow is disabled for walkable scenes; if the scene turns out
  // to be walkable while Orbit was selected, fall back to walk so the now-
  // disabled button can't leave the panel stuck in a broken state.
  useEffect(() => {
    if (hasFirstPerson && cameraMode === "viewer") setCameraMode("first-person");
  }, [hasFirstPerson, cameraMode]);

  // Keep rows in sync with the prop when the panel can't self-fetch.
  useEffect(() => {
    if (!selfFetch) setRows(links);
  }, [links, selfFetch]);

  // Re-issue the flow query per camera mode when self-fetch is available.
  useEffect(() => {
    if (!api || !flowQuery) return;
    const controller = new AbortController();
    const { signal } = controller;
    const asked = { query: flowQueryKey, scope: scopeRef.current };
    const answer = (next: FlowLink[]) => {
      if (signal.aborted) return;
      setRows(next);
      setRowsFor(asked);
    };
    const mode = cameraMode === "all" ? undefined : cameraMode;
    api
      .flowHeatmap(
        {
          ...flowQuery,
          bins: gridSize,
          limit: 400,
          groupByOrigin: true,
          cameraMode: mode,
        },
        { signal },
      )
      .then(answer, () => answer([]));
    return () => controller.abort();
    // flowQueryKey captures flowQuery contents; the listed primitives keep the
    // fetch stable across renders without re-running on every new object identity.
  }, [api, flowQueryKey, cameraMode, gridSize]);

  // §7.8 slice 2: standpoints are the camera-position voxels the links were made
  // from. Roll the position-aware rows up per origin voxel (count + count-weighted
  // average world point) so the panel can list and gate by where the viewer stood.
  const standpoints = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        voxel: [number, number, number];
        count: number;
        ox: number;
        oy: number;
        oz: number;
        wsum: number;
      }
    >();
    for (const l of rows) {
      if (!l.originVoxel) continue;
      const key = voxelKey(l.originVoxel);
      const o = l.origin;
      const cur = map.get(key);
      if (cur) {
        cur.count += l.count;
        if (o) {
          cur.ox += o[0] * l.count;
          cur.oy += o[1] * l.count;
          cur.oz += o[2] * l.count;
          cur.wsum += l.count;
        }
      } else {
        map.set(key, {
          key,
          voxel: l.originVoxel,
          count: l.count,
          ox: o ? o[0] * l.count : 0,
          oy: o ? o[1] * l.count : 0,
          oz: o ? o[2] * l.count : 0,
          wsum: o ? l.count : 0,
        });
      }
    }
    return [...map.values()]
      .map((s) => ({
        key: s.key,
        voxel: s.voxel,
        count: s.count,
        origin:
          s.wsum > 0
            ? ([s.ox / s.wsum, s.oy / s.wsum, s.oz / s.wsum] as [number, number, number])
            : undefined,
      }))
      .sort((a, b) => b.count - a.count);
  }, [rows]);

  const hasStandpoints = standpoints.length > 0;

  const selectedStandpoint = useMemo(
    () =>
      standpointFocus === ALL ? null : (standpoints.find((s) => s.key === standpointFocus) ?? null),
    [standpoints, standpointFocus],
  );

  // §7.8 slice 3: the three-column standpoint → gaze-sector → mesh graph. Built
  // from the same position-aware rows; capped + tail-folded so it stays legible.
  const twoStage = useMemo(
    () => buildTwoStageGraph(rows, standpoints, gridSize, TWO_STAGE_CAPS),
    [rows, standpoints, gridSize],
  );
  const isTwoStage = viewMode === "twostage" && hasStandpoints;

  // Fall back to the aggregate view when no standpoints are available.
  useEffect(() => {
    if (viewMode === "twostage" && !hasStandpoints) setViewMode("aggregate");
  }, [viewMode, hasStandpoints]);

  // The links actually rendered: either collapsed across all standpoints (the
  // §7.5 view) or filtered to one standpoint voxel. Collapsing sums duplicate
  // (azimuth, elevation, mesh) rows that differ only by origin.
  const effectiveLinks = useMemo<FlowLink[]>(() => {
    if (standpointFocus !== ALL && hasStandpoints) {
      return rows.filter((l) => l.originVoxel && voxelKey(l.originVoxel) === standpointFocus);
    }
    if (!hasStandpoints) return rows;
    const map = new Map<string, FlowLink>();
    for (const l of rows) {
      const k = `${l.azimuth_bin}|${l.elevation_bin}|${l.mesh}`;
      const cur = map.get(k);
      if (cur) cur.count += l.count;
      else
        map.set(k, {
          azimuth_bin: l.azimuth_bin,
          elevation_bin: l.elevation_bin,
          mesh: l.mesh,
          count: l.count,
        });
    }
    return [...map.values()];
  }, [rows, standpointFocus, hasStandpoints]);

  const visible = useMemo(() => {
    const sorted = [...effectiveLinks].sort((a, b) => b.count - a.count);
    return sorted.slice(0, Math.max(1, maxLinks));
  }, [effectiveLinks, maxLinks]);

  const meshCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const link of visible) map.set(link.mesh, (map.get(link.mesh) ?? 0) + link.count);
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [visible]);

  const sourceCounts = useMemo(() => {
    const map = new Map<string, { azimuthBin: number; elevationBin: number; count: number }>();
    for (const link of visible) {
      const key = sourceKey(link.azimuth_bin, link.elevation_bin);
      const cur = map.get(key);
      if (cur) cur.count += link.count;
      else {
        map.set(key, {
          azimuthBin: link.azimuth_bin,
          elevationBin: link.elevation_bin,
          count: link.count,
        });
      }
    }
    return [...map.values()].sort((a, b) => b.count - a.count);
  }, [visible]);

  // Keep filters valid when top-N links shift under new global filters. These
  // validate against the aggregate-view option lists, so they only run there;
  // switching view mode resets all three focuses below.
  useEffect(() => {
    if (isTwoStage || meshFocus === ALL) return;
    if (!meshCounts.some(([name]) => name === meshFocus)) {
      setMeshFocus(ALL);
    }
  }, [isTwoStage, meshFocus, meshCounts]);

  useEffect(() => {
    if (isTwoStage || sourceFocus === ALL) return;
    if (!sourceCounts.some((s) => sourceKey(s.azimuthBin, s.elevationBin) === sourceFocus)) {
      setSourceFocus(ALL);
    }
  }, [isTwoStage, sourceFocus, sourceCounts]);

  // Drop a standpoint selection that no longer exists under new global filters.
  useEffect(() => {
    if (isTwoStage || standpointFocus === ALL) return;
    if (!standpoints.some((s) => s.key === standpointFocus)) {
      setStandpointFocus(ALL);
    }
  }, [isTwoStage, standpointFocus, standpoints]);

  // Reset focus when switching between aggregate and two-stage views, since the
  // selector option sets differ (e.g. two-stage adds "other" buckets).
  useEffect(() => {
    setMeshFocus(ALL);
    setSourceFocus(ALL);
    setStandpointFocus(ALL);
  }, [viewMode]);

  const activeCount = useMemo(() => {
    if (isTwoStage) {
      return twoStage.ribbons.filter((r) => {
        const spOk = standpointFocus === ALL || r.standpointId === standpointFocus;
        const gazeOk =
          sourceFocus === ALL || sourceKey(r.azimuthBin, r.elevationBin) === sourceFocus;
        const meshOk = meshFocus === ALL || r.meshId === meshFocus;
        return spOk && gazeOk && meshOk;
      }).length;
    }
    return visible.filter((link) => {
      const sourceOk =
        sourceFocus === ALL || sourceKey(link.azimuth_bin, link.elevation_bin) === sourceFocus;
      const meshOk = meshFocus === ALL || link.mesh === meshFocus;
      return sourceOk && meshOk;
    }).length;
  }, [isTwoStage, twoStage, visible, meshFocus, sourceFocus, standpointFocus]);

  const totalCount = isTwoStage ? twoStage.ribbons.length : visible.length;

  // Mode-aware selector option lists (aggregate links vs. capped two-stage graph).
  const standpointOptions = useMemo(() => {
    if (isTwoStage) {
      return twoStage.standpoints.map((n) => ({ value: n.id, label: `${n.label} · ${n.count}` }));
    }
    return standpoints.slice(0, 24).map((s) => ({
      value: s.key,
      label: `[${s.voxel[0]}, ${s.voxel[1]}, ${s.voxel[2]}] · ${s.count}`,
    }));
  }, [isTwoStage, twoStage, standpoints]);

  const gazeOptions = useMemo(() => {
    if (isTwoStage) {
      const m = new Map<string, { az: number; el: number; count: number }>();
      for (const r of twoStage.ribbons) {
        const k = sourceKey(r.azimuthBin, r.elevationBin);
        const cur = m.get(k);
        if (cur) cur.count += r.count;
        else m.set(k, { az: r.azimuthBin, el: r.elevationBin, count: r.count });
      }
      return [...m.values()]
        .sort((a, b) => b.count - a.count)
        .map((s) => ({ value: sourceKey(s.az, s.el), label: `(${s.az}, ${s.el}) · ${s.count}` }));
    }
    return sourceCounts.map((s) => ({
      value: sourceKey(s.azimuthBin, s.elevationBin),
      label: `(${s.azimuthBin}, ${s.elevationBin}) · ${s.count}`,
    }));
  }, [isTwoStage, twoStage, sourceCounts]);

  const meshOptions = useMemo(() => {
    if (isTwoStage) {
      return twoStage.meshes.map((n) => ({ value: n.id, label: `${n.label} · ${n.count}` }));
    }
    return meshCounts.map(([name, count]) => ({ value: name, label: `${name} · ${count}` }));
  }, [isTwoStage, twoStage, meshCounts]);

  // Latest data/focus kept in refs so the scene build can read the
  // newest values without listing them as deps: the scene builds once and only
  // the content is repainted in place (never the camera). See WorldHeatmap3D.
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const twoStageRef = useRef(twoStage);
  twoStageRef.current = twoStage;
  const proxyMeshesRef = useRef(proxyMeshes);
  proxyMeshesRef.current = proxyMeshes;
  const meshCountsRef = useRef(meshCounts);
  meshCountsRef.current = meshCounts;
  const meshFocusRef = useRef(meshFocus);
  meshFocusRef.current = meshFocus;
  const sourceFocusRef = useRef(sourceFocus);
  sourceFocusRef.current = sourceFocus;
  const standpointFocusRef = useRef(standpointFocus);
  standpointFocusRef.current = standpointFocus;
  const selectedStandpointRef = useRef(selectedStandpoint);
  selectedStandpointRef.current = selectedStandpoint;
  // Build the engine/scene/camera ONCE per structural mode (aggregate vs
  // two-stage, grid size), then repaint the data-driven content in place on every
  // refresh. The camera is framed a single time at build so live data updates
  // never reset the user's orbit position (design §7.5/§7.8). Each backend is its
  // own chunk, fetched only when chosen (ADR 0056).
  const { canvasRef, canvasKey, sceneRef, phase, error } = usePanelScene<
    FlowSceneInputs,
    OrbitPanelScene
  >({
    enabled: isTwoStage ? twoStage.ribbons.length > 0 : visible.length > 0,
    deps: [isTwoStage, gridSize],
    load: async (backend) =>
      backend === "lite"
        ? (await import("./flowSankey/sceneLite")).buildFlowScene
        : (await import("./flowSankey/sceneCore")).buildFlowScene,
    inputs: (canvas) => ({
      canvas,
      inputTarget: canvas.parentElement ?? canvas,
      twoStage: isTwoStage,
      gridSize,
      data: () => ({
        links: visibleRef.current,
        twoStage: twoStageRef.current,
        proxyMeshes: proxyMeshesRef.current,
        meshCounts: meshCountsRef.current,
        meshFocus: meshFocusRef.current,
        sourceFocus: sourceFocusRef.current,
        standpointFocus: standpointFocusRef.current,
        selectedStandpoint: selectedStandpointRef.current,
      }),
      onHover: setTip,
    }),
    errorMessage: "Failed to render flow links.",
    onTeardown: () => setTip(null),
  });

  // Repaint the data-driven content in place when the links / focus filters
  // change — this never rebuilds the engine or reframes the camera.
  // Content-stable inputs (see `useStableArray`): a host that rebuilds an array
  // prop on every render must not repaint the scene each time.
  const stableVisible = useStableArray(visible);
  const stableProxyMeshes = useStableArray(proxyMeshes);
  useEffect(() => {
    sceneRef.current?.sync();
  }, [
    stableVisible,
    twoStage,
    stableProxyMeshes,
    meshFocus,
    sourceFocus,
    standpointFocus,
    selectedStandpoint,
  ]);

  return (
    <div className="relative">
      <canvas
        key={canvasKey}
        ref={canvasRef}
        className="aspect-video w-full rounded-lg border border-edge bg-ink"
      />
      {tip ? (
        <div
          className="pointer-events-none absolute z-10 max-w-[16rem] truncate rounded border border-edge bg-ink/90 px-1.5 py-0.5 text-xs text-white shadow backdrop-blur"
          style={{ left: tip.x + 12, top: tip.y + 12 }}
        >
          {tip.label}
        </div>
      ) : null}
      {pending ? (
        // Covers the canvas and its controls, and keeps the scene and the camera.
        <div className="absolute inset-0 z-20 grid place-items-center rounded-lg bg-ink text-sm text-fg-muted">
          Loading…
        </div>
      ) : null}
      {phase === "ready" ? (
        <>
          <div className="absolute left-3 top-3 flex flex-wrap gap-2">
            {hasStandpoints ? (
              <div className="flex items-center gap-1 rounded-md border border-edge bg-ink/80 p-0.5 text-xs backdrop-blur">
                <ViewToggleButton active={!isTwoStage} onClick={() => setViewMode("aggregate")}>
                  Aggregate
                </ViewToggleButton>
                <ViewToggleButton active={isTwoStage} onClick={() => setViewMode("twostage")}>
                  Two-stage
                </ViewToggleButton>
              </div>
            ) : null}
            {selfFetch ? (
              <div className="flex items-center gap-1 rounded-md border border-edge bg-ink/80 p-0.5 text-xs backdrop-blur">
                <ViewToggleButton
                  active={cameraMode === "first-person"}
                  onClick={() => setCameraMode("first-person")}
                >
                  Walk
                </ViewToggleButton>
                <ViewToggleButton
                  active={cameraMode === "viewer"}
                  onClick={() => setCameraMode("viewer")}
                  disabled={hasFirstPerson}
                  title={
                    hasFirstPerson
                      ? "Orbit (viewer) flow isn't available for walkable scenes"
                      : undefined
                  }
                >
                  Orbit
                </ViewToggleButton>
                <ViewToggleButton
                  active={cameraMode === "all"}
                  onClick={() => setCameraMode("all")}
                >
                  All
                </ViewToggleButton>
              </div>
            ) : null}
            {hasStandpoints ? (
              <FlowSelect
                label="Standpoint"
                value={standpointFocus}
                onChange={setStandpointFocus}
                allLabel="All standpoints"
                options={standpointOptions}
              />
            ) : null}
            <FlowSelect
              label={isTwoStage ? "Gaze" : "Source"}
              value={sourceFocus}
              onChange={setSourceFocus}
              allLabel={isTwoStage ? "All gaze sectors" : "All sources"}
              options={gazeOptions}
            />
            <FlowSelect
              label="Mesh"
              value={meshFocus}
              onChange={setMeshFocus}
              allLabel="All meshes"
              options={meshOptions}
            />
          </div>
          {isTwoStage ? (
            <StandpointMinimap
              standpoints={standpoints}
              proxyMeshes={proxyMeshes}
              selectedKey={standpointFocus}
              onSelect={(key) => setStandpointFocus((cur) => (cur === key ? ALL : key))}
            />
          ) : null}
          <div className="pointer-events-none absolute bottom-3 right-3 flex max-w-[20rem] flex-col items-end gap-2">
            {selfFetch && !hasFirstPerson ? (
              <div className="rounded-md border border-edge bg-ink/80 px-2 py-1 text-xs text-fg-muted backdrop-blur">
                Orbit-dominated scene — viewer <em>position</em> adds little here. Use the{" "}
                <strong>View dome</strong> (§7.5) above for where viewers looked.
              </div>
            ) : null}
            <div className="rounded-md border border-edge bg-ink/80 px-2 py-1 text-xs text-fg backdrop-blur">
              Active links: {activeCount}/{totalCount}
            </div>
          </div>
          <ZoomButtons
            onZoom={(f) => sceneRef.current?.zoom(f)}
            onReset={() => sceneRef.current?.resetView()}
          />
          <HeatLegend
            title="Flow volume"
            lowLabel="fewer links"
            highLabel="dominant links"
            note={
              isTwoStage
                ? "Three columns: standpoint → gaze sector → mesh. Top standpoints/meshes are kept; the tail folds into an “Other” node. Pick a standpoint (or click the minimap), gaze sector, or mesh to emphasize matching ribbons."
                : "Each arc aggregates clicks from one camera-direction bin to a mesh. Pick a source or mesh to emphasize matching links and dim the rest."
            }
          />
        </>
      ) : (
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-fg-muted">
          {phase === "loading"
            ? "Rendering…"
            : phase === "empty"
              ? "No aggregate flow links in range."
              : phase === "error"
                ? (error ?? "Flow view unavailable.")
                : null}
        </div>
      )}
    </div>
  );
}

function FlowSelect({
  label,
  value,
  onChange,
  allLabel,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  allLabel: string;
  options: { value: string; label: string }[];
}) {
  return (
    <label className="flex items-center gap-1.5 rounded-md border border-edge bg-ink/80 px-2 py-1 text-xs text-fg backdrop-blur">
      <span className="font-medium text-fg-muted">{label}</span>
      <select
        className="max-w-[12rem] bg-transparent text-white outline-none"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value={ALL}>{allLabel}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function ViewToggleButton({
  active,
  onClick,
  children,
  disabled = false,
  title,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`rounded px-2 py-0.5 font-medium transition ${
        disabled
          ? "cursor-not-allowed text-fg-muted/40"
          : active
            ? "bg-amber text-ink"
            : "text-fg-muted hover:text-fg"
      }`}
    >
      {children}
    </button>
  );
}

/**
 * Birdview (XZ-plane) minimap of the standpoint voxels over the proxy-mesh
 * footprints (§7.8 slice 3). Lets the left column read spatially and supports
 * click-to-pick of a standpoint.
 */
function StandpointMinimap({
  standpoints,
  proxyMeshes,
  selectedKey,
  onSelect,
}: {
  standpoints: FlowStandpoint[];
  proxyMeshes: SceneProxyMesh[];
  selectedKey: string;
  onSelect: (key: string) => void;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const W = 150;
  const H = 110;
  const pad = 8;

  const placed = useMemo(() => standpoints.filter((s) => s.origin), [standpoints]);

  const bounds = useMemo(() => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const consider = (x: number, z: number) => {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    };
    for (const m of proxyMeshes) {
      consider(m.aabb[0], m.aabb[2]);
      consider(m.aabb[3], m.aabb[5]);
    }
    for (const s of placed) consider(s.origin![0], s.origin![2]);
    if (!Number.isFinite(minX)) return { minX: -1, maxX: 1, minZ: -1, maxZ: 1 };
    if (maxX - minX < 1e-3) {
      minX -= 1;
      maxX += 1;
    }
    if (maxZ - minZ < 1e-3) {
      minZ -= 1;
      maxZ += 1;
    }
    return { minX, maxX, minZ, maxZ };
  }, [proxyMeshes, placed]);

  const toPx = useMemo(() => {
    const sx = (W - pad * 2) / (bounds.maxX - bounds.minX);
    const sz = (H - pad * 2) / (bounds.maxZ - bounds.minZ);
    const s = Math.min(sx, sz);
    return (x: number, z: number): [number, number] => [
      pad + (x - bounds.minX) * s,
      pad + (z - bounds.minZ) * s,
    ];
  }, [bounds]);

  const maxCount = useMemo(() => placed.reduce((m, s) => Math.max(m, s.count), 1), [placed]);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    canvas!.width = W * dpr;
    canvas!.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "rgba(8,10,14,0.85)";
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = "rgba(120,140,170,0.35)";
    ctx.lineWidth = 1;
    for (const m of proxyMeshes) {
      const [x0, y0] = toPx(m.aabb[0], m.aabb[2]);
      const [x1, y1] = toPx(m.aabb[3], m.aabb[5]);
      ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    }

    for (const s of placed) {
      const [px, py] = toPx(s.origin![0], s.origin![2]);
      const r = 2 + (s.count / maxCount) * 4;
      const selected = s.key === selectedKey;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = selected ? "rgba(242,115,242,1)" : "rgba(242,115,242,0.55)";
      ctx.fill();
      if (selected) {
        ctx.beginPath();
        ctx.arc(px, py, r + 2.5, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(255,255,255,0.9)";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  }, [proxyMeshes, placed, toPx, maxCount, selectedKey]);

  const handleClick = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const canvas = ref.current;
    if (!canvas || placed.length === 0) return;
    const rect = canvas.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * W;
    const my = ((e.clientY - rect.top) / rect.height) * H;
    let best: FlowStandpoint | null = null;
    let bestD = Infinity;
    for (const s of placed) {
      const [px, py] = toPx(s.origin![0], s.origin![2]);
      const d = (px - mx) ** 2 + (py - my) ** 2;
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    if (best && bestD <= 14 * 14) onSelect(best.key);
  };

  return (
    <div className="absolute right-3 top-3 rounded-md border border-edge bg-ink/80 p-1 backdrop-blur">
      <div className="px-1 pb-0.5 text-[10px] font-medium text-fg-muted">
        Standpoints (top view)
      </div>
      <canvas ref={ref} className="h-27.5 w-37.5 cursor-pointer rounded" onClick={handleClick} />
    </div>
  );
}
