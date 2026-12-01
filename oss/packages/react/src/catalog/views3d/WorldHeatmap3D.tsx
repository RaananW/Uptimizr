"use client";

import { useEffect, useRef, useState } from "react";
import type { SceneProxyMesh, WorldHeatmapBin } from "../../api";
import { useStableArray } from "../lib/stableArray";
import type { HoverTip } from "../lib/sceneHover";
import { detectRenderBackend } from "../render/backend";
import type { MarkerShape } from "./worldHeatmap/model";
import type { WorldHeatmapScene, WorldHeatmapSceneInputs } from "./worldHeatmap/types";
import { HeatLegend } from "../views/HeatLegend";
import { ZoomButtons } from "../views/ZoomButtons";

type Phase = "loading" | "ready" | "empty" | "error";

/** Props shared by the body view and the chrome-wrapped legacy component. */
interface WorldHeatmap3DViewProps {
  voxels: WorldHeatmapBin[];
  cellSize: number;
  proxyMeshes?: SceneProxyMesh[];
  legendTitle?: string;
  legendLow?: string;
  legendHigh?: string;
  legendNote?: string;
  emptyLabel?: string;
  /**
   * Scene-wide totals (ADR 0040 §3). When the rendered voxels are a truncated
   * top-N slice, this lets the legend say "showing top N of M cells" so cold
   * spots and overall coverage aren't mistaken for the whole picture.
   */
  totals?: { cells: number; hits: number };
  /**
   * Optional per-voxel hover labels, indexed to match `voxels` (#145). When
   * supplied, each marker becomes pickable and hovering it shows the label — used
   * by the perf heatmap to surface the honest FPS behind each cell's heat, since
   * the heat channel there encodes "slowness" rather than a raw count. Omit it
   * (the default) for the pointer/gaze heatmaps, which stay non-pickable.
   */
  voxelLabels?: (string | null)[];
}

/**
 * World-space (3D) pointer heatmap — the panel BODY only (no chrome). Renders
 * each populated voxel as a marker (sphere by default, cube optional), colored
 * and sized by hit density, using thin instances so thousands of voxels stay a
 * single draw call. When a registered scene proxy is supplied, its per-mesh
 * AABBs are drawn as a faint wireframe backdrop so hotspots read against the
 * developer's actual scene (ADR 0014). The engine loads dynamically (browser-only):
 * Babylon Lite on WebGPU, or Babylon core over WebGL when there is no WebGPU
 * adapter or Lite fails to start (ADR 0056).
 *
 * The host supplies title/subtitle via the ADR 0036 panel contract (the OSS
 * catalog's `worldHeatmapPanel`, or a host wrapping this view in its own chrome).
 */
export function WorldHeatmap3DView({
  voxels,
  cellSize,
  proxyMeshes = [],
  legendTitle = "Pointer-hit density",
  legendLow = "few hits",
  legendHigh = "most hits",
  legendNote = "Each marker is a voxel where the pointer hit your scene. Color & size scale with hits, normalized to the 95th-percentile cell so a few hotspots don't wash out the rest.",
  emptyLabel = "No 3D hit-points in range.",
  totals,
  voxelLabels,
}: WorldHeatmap3DViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // The built scene (either backend). Live data repaints and the zoom buttons
  // go through it; it is null until the async build finishes.
  const sceneRef = useRef<WorldHeatmapScene | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState<string | null>(null);
  const [markerShape, setMarkerShape] = useState<MarkerShape>("sphere");
  const [tip, setTip] = useState<HoverTip | null>(null);
  // Set once Babylon Lite fails to start. A canvas that already holds a WebGPU
  // context can never get a WebGL one, so the fallback remounts a fresh canvas
  // (keyed on this flag) and rebuilds the scene on Babylon core.
  const [forceCore, setForceCore] = useState(false);
  // The previous scene build, settled only once it has finished AND been
  // disposed. Two engines must never share one canvas: they share its GL/GPU
  // context, so disposing the stale one (e.g. React StrictMode's mount-unmount-
  // mount in dev) would kill the live one's context. Each build waits for this.
  const buildChainRef = useRef<Promise<void>>(Promise.resolve());

  // Latest data is read through refs so the heavy lifecycle effect (which builds
  // the engine and frames the camera) does NOT re-run when live data refreshes —
  // that teardown/rebuild is what made the panel flicker and snap the camera back
  // to its default. Instead a live refresh only repaints the instance buffers in
  // place (see the data effect below), leaving the engine and the user's camera
  // untouched.
  const voxelsRef = useRef(voxels);
  const proxyMeshesRef = useRef(proxyMeshes);
  const voxelLabelsRef = useRef(voxelLabels);
  voxelsRef.current = voxels;
  proxyMeshesRef.current = proxyMeshes;
  voxelLabelsRef.current = voxelLabels;

  // The scene only needs (re)building when there is something to show or when a
  // structural input changes (marker shape / cell size). Data churn keeps this
  // boolean stable, so the lifecycle effect stays put across live refreshes.
  const hasContent = voxels.length > 0 || proxyMeshes.length > 0;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!hasContent) {
      setPhase("empty");
      return;
    }

    let disposed = false;
    let built: WorldHeatmapScene | null = null;
    setPhase("loading");
    setError(null);

    const inputs: WorldHeatmapSceneInputs = {
      canvas,
      inputTarget: canvas.parentElement ?? canvas,
      cellSize,
      markerShape,
      data: () => ({
        voxels: voxelsRef.current,
        proxyMeshes: proxyMeshesRef.current,
        voxelLabels: voxelLabelsRef.current,
      }),
      onHover: setTip,
    };

    const previous = buildChainRef.current;
    const run = (async () => {
      try {
        await previous;
        if (disposed) return;
        // Each backend is its own chunk, fetched only here: Lite (WebGPU) by
        // default, Babylon core (WebGL) only when there is no WebGPU adapter or
        // Lite fails to start. Neither is part of the initial bundle.
        const backend = forceCore ? "core" : await detectRenderBackend();
        const mod =
          backend === "lite"
            ? await import("./worldHeatmap/sceneLite")
            : await import("./worldHeatmap/sceneCore");
        // Bail before creating an engine if this build was superseded meanwhile.
        if (disposed) return;
        let scene: WorldHeatmapScene;
        if (backend === "lite") {
          try {
            scene = await mod.buildWorldHeatmapScene(inputs);
          } catch (err) {
            if (disposed) return;
            console.warn("[uptimizr] Babylon Lite failed to start; using the WebGL fallback.", err);
            setForceCore(true);
            return;
          }
        } else {
          scene = await mod.buildWorldHeatmapScene(inputs);
        }
        if (disposed) {
          scene.dispose();
          return;
        }
        built = scene;
        sceneRef.current = scene;
        canvas.dataset.renderer = backend;
        setPhase("ready");
      } catch (err) {
        if (disposed) return;
        setPhase("error");
        setError(err instanceof Error ? err.message : "Failed to render heatmap.");
      }
    })();
    buildChainRef.current = run;

    return () => {
      disposed = true;
      sceneRef.current = null;
      built?.dispose();
      setTip(null);
    };
    // Structural inputs only: the scene is rebuilt when the marker shape or cell
    // size changes, or when it first has something to show. Live `voxels` /
    // `proxyMeshes` / `voxelLabels` updates are applied in place by the effect
    // below without rebuilding.
  }, [markerShape, cellSize, hasContent, forceCore]);

  // Repaint on every data change without recreating the engine or camera. When
  // the scene isn't built yet (initial async load) this is a no-op; the
  // lifecycle effect performs the first paint itself once ready.
  // Content-stable inputs (see `useStableArray`): a host that rebuilds an array
  // prop on every render must not repaint the scene each time.
  const stableVoxels = useStableArray(voxels);
  const stableProxyMeshes = useStableArray(proxyMeshes);
  const stableLabels = useStableArray(voxelLabels);
  useEffect(() => {
    sceneRef.current?.sync();
  }, [stableVoxels, stableProxyMeshes, stableLabels]);

  // ADR 0040 §3: when the voxel list is a truncated top-N slice, surface the true
  // totals so cold spots / overall coverage read correctly. Number truncation is
  // detected by comparing the rendered cells to the scene-wide occupied total.
  const coverageNote = totals
    ? totals.cells > voxels.length
      ? ` Showing the ${voxels.length.toLocaleString()} busiest of ${totals.cells.toLocaleString()} occupied cells (${totals.hits.toLocaleString()} total hits).`
      : ` ${totals.cells.toLocaleString()} occupied cells, ${totals.hits.toLocaleString()} total hits.`
    : "";

  return (
    <div className="relative">
      <canvas
        key={forceCore ? "core" : "auto"}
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
      {phase === "ready" ? (
        <>
          <MarkerShapeToggle shape={markerShape} onChange={setMarkerShape} />
          <ZoomButtons
            onZoom={(f) => sceneRef.current?.zoom(f)}
            onReset={() => sceneRef.current?.resetView()}
          />
          <HeatLegend
            title={legendTitle}
            lowLabel={legendLow}
            highLabel={legendHigh}
            note={legendNote + coverageNote}
          />
        </>
      ) : (
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-fg-muted">
          {phase === "loading"
            ? "Rendering…"
            : phase === "empty"
              ? emptyLabel
              : phase === "error"
                ? (error ?? "Heatmap unavailable.")
                : null}
        </div>
      )}
    </div>
  );
}

/** Top-left segmented control to switch the voxel marker between spheres and cubes. */
function MarkerShapeToggle({
  shape,
  onChange,
}: {
  shape: MarkerShape;
  onChange: (shape: MarkerShape) => void;
}) {
  const base =
    "h-8 px-2.5 text-xs font-medium leading-none transition first:rounded-l-md last:rounded-r-md";
  const cls = (active: boolean) =>
    `${base} ${active ? "bg-ink text-white" : "bg-ink/80 text-fg hover:text-white"}`;
  const sphereActive = shape === "sphere";
  const cubeActive = shape === "cube";
  return (
    <div
      className="absolute left-3 top-3 flex overflow-hidden rounded-md border border-edge backdrop-blur"
      role="group"
      aria-label="Voxel marker shape"
    >
      <button
        type="button"
        className={cls(sphereActive)}
        aria-pressed={sphereActive}
        onClick={() => onChange("sphere")}
      >
        Spheres
      </button>
      <button
        type="button"
        className={cls(cubeActive)}
        aria-pressed={cubeActive}
        onClick={() => onChange("cube")}
      >
        Cubes
      </button>
    </div>
  );
}
