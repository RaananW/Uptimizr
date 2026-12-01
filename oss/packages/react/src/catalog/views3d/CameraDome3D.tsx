"use client";

import { useEffect, useRef, useState } from "react";
import type { DirectionBin } from "../../api";
import { useStableArray } from "../lib/stableArray";
import type { HoverTip } from "../lib/sceneHover";
import type { OrbitPanelScene } from "../render/panelTypes";
import { usePanelScene } from "../render/usePanelScene";
import type { DomeMode } from "./cameraDome/model";
import type { DomeSceneInputs } from "./cameraDome/types";
import { HeatLegend } from "../views/HeatLegend";
import { ZoomButtons } from "../views/ZoomButtons";

/**
 * 3D view-direction ("gaze") dome. The camera-direction heatmap is spherical by
 * nature — each sample is a look-direction — so this maps every populated
 * azimuth/elevation bin onto the surface of a unit sphere as a marker, colored
 * and sized by how often that direction was viewed. It's the 3D companion to the
 * flat polar `CameraDirectionHeatmap`: orbit the dome to read the distribution
 * the way the audience actually looked around. The engine loads dynamically
 * (browser-only): Babylon Lite on WebGPU, else Babylon core over WebGL (ADR 0056).
 */
export function CameraDome3DView({ bins, gridSize }: { bins: DirectionBin[]; gridSize: number }) {
  const [mode, setMode] = useState<DomeMode>("markers");
  const [tip, setTip] = useState<HoverTip | null>(null);

  // Latest bins and mode are read through refs: a refresh or a mode change
  // repaints in place and never resets the user's orbit camera.
  const binsRef = useRef(bins);
  const gridSizeRef = useRef(gridSize);
  const modeRef = useRef(mode);
  binsRef.current = bins;
  gridSizeRef.current = gridSize;
  modeRef.current = mode;

  const { canvasRef, canvasKey, sceneRef, phase, error } = usePanelScene<
    DomeSceneInputs,
    OrbitPanelScene
  >({
    enabled: bins.length > 0,
    deps: [],
    load: async (backend) =>
      backend === "lite"
        ? (await import("./cameraDome/sceneLite")).buildDomeScene
        : (await import("./cameraDome/sceneCore")).buildDomeScene,
    inputs: (canvas) => ({
      canvas,
      inputTarget: canvas.parentElement ?? canvas,
      data: () => ({ bins: binsRef.current, gridSize: gridSizeRef.current, mode: modeRef.current }),
      onHover: setTip,
    }),
    errorMessage: "Failed to render dome.",
    onTeardown: () => setTip(null),
  });

  // Content-stable inputs (see `useStableArray`): a host that rebuilds an array
  // prop on every render must not repaint the scene each time.
  const stableBins = useStableArray(bins);
  useEffect(() => {
    sceneRef.current?.sync();
  }, [stableBins, gridSize, mode]);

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
      {phase === "ready" ? (
        <>
          <div className="absolute left-3 top-3 flex overflow-hidden rounded-md border border-edge bg-ink/80 text-xs backdrop-blur">
            {(["markers", "skydome"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`px-2.5 py-1 ${
                  mode === m ? "bg-fg/15 font-medium text-white" : "text-fg-muted hover:text-fg"
                }`}
              >
                {m === "markers" ? "Markers" : "Skydome"}
              </button>
            ))}
          </div>
          <ZoomButtons
            onZoom={(f) => sceneRef.current?.zoom(f)}
            onReset={() => sceneRef.current?.resetView()}
          />
          <HeatLegend
            title="Gaze density"
            lowLabel="rarely"
            highLabel="most-viewed"
            note={
              mode === "markers"
                ? "Each marker is a look-direction (camera forward). Blue line = forward, ring = horizon. Color & size scale with how often that direction was viewed."
                : "Continuous equirectangular heat field: the same gaze bins splatted into a smooth thermal texture wrapped on the dome. The in-scene SDK overlay (showGazeSkydome) renders this inward so you can stand inside it in WebXR."
            }
          />
        </>
      ) : (
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-fg-muted">
          {phase === "loading"
            ? "Rendering…"
            : phase === "empty"
              ? "No camera samples in range."
              : phase === "error"
                ? (error ?? "Dome unavailable.")
                : null}
        </div>
      )}
    </div>
  );
}
