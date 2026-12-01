"use client";

import { useEffect, useRef, useState } from "react";
import type { SceneProxyMesh, WorldHeatmapBin } from "../../api";
import { useStableArray } from "../lib/stableArray";
import type { HoverTip } from "../lib/sceneHover";
import type { OrbitPanelScene } from "../render/panelTypes";
import { usePanelScene } from "../render/usePanelScene";
import type { LayerMode } from "./gazeClickDivergence/model";
import type { DivergenceSceneInputs } from "./gazeClickDivergence/types";
import { ZoomButtons } from "../views/ZoomButtons";

/**
 * Gaze-vs-click divergence overlay — the panel BODY only (no chrome). Overlays
 * two world-space voxel grids: where viewers *look* (gaze, a cool blue→cyan
 * ramp) against where they *act* (pointer clicks, the warm heat ramp), drawn
 * over the registered scene proxy (ADR 0014). This reveals attention that never
 * converts to interaction — areas that draw the eye but not the cursor.
 *
 * The "Divergence" mode computes a per-voxel normalized difference client-side
 * (each grid normalized to its own busiest cell, so the comparison is fair) and
 * colors each cell by which signal dominates: warm = click-heavy, cool =
 * gaze-heavy. Both grids must share the same `cellSize` so the voxels align.
 *
 * The engine loads dynamically (browser-only): Babylon Lite on WebGPU, else
 * Babylon core over WebGL (ADR 0056). {@link GazeClickDivergence3D} wraps this in
 * panel chrome for legacy call sites.
 */
export function GazeClickDivergence3DView({
  gazeVoxels,
  clickVoxels,
  cellSize,
  proxyMeshes = [],
}: {
  gazeVoxels: WorldHeatmapBin[];
  clickVoxels: WorldHeatmapBin[];
  cellSize: number;
  proxyMeshes?: SceneProxyMesh[];
}) {
  const [mode, setMode] = useState<LayerMode>("overlay");
  const [tip, setTip] = useState<HoverTip | null>(null);

  // Latest data and mode are read through refs: a data refresh or a mode change
  // repaints the layers in place and never resets the user's orbit camera.
  const gazeVoxelsRef = useRef(gazeVoxels);
  const clickVoxelsRef = useRef(clickVoxels);
  const proxyMeshesRef = useRef(proxyMeshes);
  const modeRef = useRef(mode);
  gazeVoxelsRef.current = gazeVoxels;
  clickVoxelsRef.current = clickVoxels;
  proxyMeshesRef.current = proxyMeshes;
  modeRef.current = mode;

  const { canvasRef, canvasKey, sceneRef, phase, error } = usePanelScene<
    DivergenceSceneInputs,
    OrbitPanelScene
  >({
    enabled: gazeVoxels.length > 0 || clickVoxels.length > 0 || proxyMeshes.length > 0,
    deps: [cellSize],
    load: async (backend) =>
      backend === "lite"
        ? (await import("./gazeClickDivergence/sceneLite")).buildDivergenceScene
        : (await import("./gazeClickDivergence/sceneCore")).buildDivergenceScene,
    inputs: (canvas) => ({
      canvas,
      inputTarget: canvas.parentElement ?? canvas,
      cellSize,
      data: () => ({
        gazeVoxels: gazeVoxelsRef.current,
        clickVoxels: clickVoxelsRef.current,
        proxyMeshes: proxyMeshesRef.current,
        mode: modeRef.current,
      }),
      onHover: setTip,
    }),
    errorMessage: "Failed to render overlay.",
    onTeardown: () => setTip(null),
  });

  // Content-stable inputs (see `useStableArray`): a host that rebuilds an array
  // prop on every render must not repaint the scene each time.
  const stableGaze = useStableArray(gazeVoxels);
  const stableClicks = useStableArray(clickVoxels);
  const stableProxyMeshes = useStableArray(proxyMeshes);
  useEffect(() => {
    sceneRef.current?.sync();
  }, [stableGaze, stableClicks, stableProxyMeshes, cellSize, mode]);

  return (
    <div className="relative">
      <canvas
        key={canvasKey}
        ref={canvasRef}
        className="aspect-video w-full rounded-lg border border-edge bg-ink"
      />
      {tip ? (
        <div
          className="pointer-events-none absolute z-10 max-w-64 truncate rounded border border-edge bg-ink/90 px-1.5 py-0.5 text-xs text-white shadow backdrop-blur"
          style={{ left: tip.x + 12, top: tip.y + 12 }}
        >
          {tip.label}
        </div>
      ) : null}
      {phase === "ready" ? (
        <>
          <div className="absolute left-3 top-3 flex items-center gap-1 rounded-md border border-edge bg-ink/80 p-0.5 text-xs backdrop-blur">
            <ModeButton active={mode === "overlay"} onClick={() => setMode("overlay")}>
              Overlay
            </ModeButton>
            <ModeButton active={mode === "gaze"} onClick={() => setMode("gaze")}>
              Gaze
            </ModeButton>
            <ModeButton active={mode === "click"} onClick={() => setMode("click")}>
              Clicks
            </ModeButton>
            <ModeButton active={mode === "divergence"} onClick={() => setMode("divergence")}>
              Divergence
            </ModeButton>
          </div>
          <ZoomButtons
            onZoom={(f) => sceneRef.current?.zoom(f)}
            onReset={() => sceneRef.current?.resetView()}
          />
          <DivergenceLegend mode={mode} />
        </>
      ) : (
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-fg-muted">
          {phase === "loading"
            ? "Rendering…"
            : phase === "empty"
              ? "No gaze or click hit-points in range. Enable gaze + pointer capture in the SDK."
              : phase === "error"
                ? (error ?? "Overlay unavailable.")
                : null}
        </div>
      )}
    </div>
  );
}

/** Bottom-right legend distinguishing the gaze (cool) and click (warm) layers. */
function DivergenceLegend({ mode }: { mode: LayerMode }) {
  return (
    <div className="absolute bottom-3 right-3 max-w-72 rounded-md border border-edge bg-ink/80 px-2 py-1.5 text-xs text-fg backdrop-blur">
      <div className="flex items-center gap-3">
        <span className="flex items-center gap-1">
          <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[#38bdf8]" />
          {mode === "divergence" ? "Gaze-heavy" : "Gaze"}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[#f4c84b]" />
          {mode === "divergence" ? "Click-heavy" : "Clicks"}
        </span>
      </div>
      <p className="mt-1 text-fg-muted">
        {mode === "divergence"
          ? "Per-voxel normalized difference: which signal dominates each cell. Color & size scale with the gap."
          : "Gaze = where viewers looked; Clicks = where they acted. Cells with gaze but no clicks are looked-at but un-acted-on."}
      </p>
    </div>
  );
}

/** Top-left segmented control button for the layer mode. */
function ModeButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded px-2 py-0.5 font-medium transition ${
        active ? "bg-amber text-ink" : "text-fg-muted hover:text-fg"
      }`}
    >
      {children}
    </button>
  );
}
