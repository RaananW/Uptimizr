"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ClickRay, SceneProxyMesh } from "../../api";
import { useStableArray } from "../lib/stableArray";
import type { HoverTip } from "../lib/sceneHover";
import type { OrbitPanelScene } from "../render/panelTypes";
import { usePanelScene } from "../render/usePanelScene";
import { ALL, voxelKey } from "./clickRays/model";
import type { ClickRaysSceneInputs } from "./clickRays/types";
import { HeatLegend } from "../views/HeatLegend";
import { ZoomButtons } from "../views/ZoomButtons";

/** A distinct camera-origin voxel a viewer clicked from (the view-gate buckets). */
interface Viewpoint {
  key: string;
  voxel: [number, number, number];
  count: number;
}

/**
 * View-gated click rays (design §7.2) and per-mesh incoming-direction rose
 * (design §7.3). Each ray connects the camera-origin voxel a click was made
 * from to the world-space hit point, correlated server-side by ASOF-joining
 * every `pointer_click` to its nearest preceding `camera_sample`.
 *
 * Picking a viewpoint gates the scene to only the rays cast from that camera
 * voxel ("what did people look at from here?"). Picking a mesh draws a rose at
 * the mesh centroid whose spokes point back toward the viewpoints its clicks
 * came from, with spoke length/color scaled by click volume ("where were people
 * standing when they clicked this?"). The engine loads dynamically (browser-only):
 * Babylon Lite on WebGPU, else Babylon core over WebGL (ADR 0056).
 */
export function ClickRays3DView({
  rays,
  cellSize,
  proxyMeshes = [],
}: {
  rays: ClickRay[];
  cellSize: number;
  proxyMeshes?: SceneProxyMesh[];
}) {
  const [focusKey, setFocusKey] = useState<string>(ALL);
  const [meshFocus, setMeshFocus] = useState<string>(ALL);
  const [tip, setTip] = useState<HoverTip | null>(null);

  // Latest data and gates are read through refs: a data refresh or a gate change
  // repaints the scene in place and never resets the user's orbit camera.
  const raysRef = useRef(rays);
  const proxyMeshesRef = useRef(proxyMeshes);
  const focusKeyRef = useRef(focusKey);
  const meshFocusRef = useRef(meshFocus);
  raysRef.current = rays;
  proxyMeshesRef.current = proxyMeshes;
  focusKeyRef.current = focusKey;
  meshFocusRef.current = meshFocus;

  const { canvasRef, canvasKey, sceneRef, phase, error } = usePanelScene<
    ClickRaysSceneInputs,
    OrbitPanelScene
  >({
    enabled: rays.length > 0,
    deps: [cellSize],
    load: async (backend) =>
      backend === "lite"
        ? (await import("./clickRays/sceneLite")).buildClickRaysScene
        : (await import("./clickRays/sceneCore")).buildClickRaysScene,
    inputs: (canvas) => ({
      canvas,
      inputTarget: canvas.parentElement ?? canvas,
      cellSize,
      data: () => ({
        rays: raysRef.current,
        proxyMeshes: proxyMeshesRef.current,
        focusKey: focusKeyRef.current,
        meshFocus: meshFocusRef.current,
      }),
      onHover: setTip,
    }),
    errorMessage: "Failed to render click rays.",
    onTeardown: () => setTip(null),
  });

  // Distinct camera-origin voxels (view-gate buckets), busiest first.
  const viewpoints = useMemo<Viewpoint[]>(() => {
    const byKey = new Map<string, Viewpoint>();
    for (const ray of rays) {
      const key = voxelKey(ray.camVoxel);
      const cur = byKey.get(key);
      if (cur) cur.count += ray.count;
      else byKey.set(key, { key, voxel: ray.camVoxel, count: ray.count });
    }
    return [...byKey.values()].sort((a, b) => b.count - a.count);
  }, [rays]);

  // Distinct clicked meshes (rose targets), busiest first.
  const meshes = useMemo<{ name: string; count: number }[]>(() => {
    const byName = new Map<string, number>();
    for (const ray of rays) {
      if (ray.mesh === "") continue;
      byName.set(ray.mesh, (byName.get(ray.mesh) ?? 0) + ray.count);
    }
    return [...byName.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);
  }, [rays]);

  // Keep filters valid when global time/scene/session filters change.
  useEffect(() => {
    if (focusKey === ALL) return;
    if (!viewpoints.some((v) => v.key === focusKey)) {
      setFocusKey(ALL);
    }
  }, [focusKey, viewpoints]);

  useEffect(() => {
    if (meshFocus === ALL) return;
    if (!meshes.some((m) => m.name === meshFocus)) {
      setMeshFocus(ALL);
    }
  }, [meshFocus, meshes]);

  // Content-stable inputs (see `useStableArray`): a host that rebuilds an array
  // prop on every render must not repaint the scene each time.
  const stableRays = useStableArray(rays);
  const stableProxyMeshes = useStableArray(proxyMeshes);
  useEffect(() => {
    sceneRef.current?.sync();
  }, [stableRays, stableProxyMeshes, cellSize, focusKey, meshFocus]);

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
          <div className="absolute left-3 top-3 flex gap-2">
            <RaysSelect
              label="Viewpoint"
              value={focusKey}
              onChange={setFocusKey}
              allLabel="All viewpoints"
              options={viewpoints.map((v) => ({
                value: v.key,
                label: `(${v.voxel.join(", ")}) · ${v.count}`,
              }))}
            />
            <RaysSelect
              label="Mesh rose"
              value={meshFocus}
              onChange={setMeshFocus}
              allLabel="No mesh focus"
              options={meshes.map((m) => ({ value: m.name, label: `${m.name} · ${m.count}` }))}
            />
          </div>
          <ZoomButtons
            onZoom={(f) => sceneRef.current?.zoom(f)}
            onReset={() => sceneRef.current?.resetView()}
          />
          <HeatLegend
            title="Click volume"
            lowLabel="few clicks"
            highLabel="most clicks"
            note="Lines run from the camera position (bright eye) to where the click landed. Pick a viewpoint to see only clicks made from there; pick a mesh to see which directions its clicks came from."
          />
        </>
      ) : (
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-fg-muted">
          {phase === "loading"
            ? "Rendering…"
            : phase === "empty"
              ? "No correlated clicks in range."
              : phase === "error"
                ? (error ?? "Click rays unavailable.")
                : null}
        </div>
      )}
    </div>
  );
}

/** Compact labelled dropdown used for the viewpoint and mesh-rose gates. */
function RaysSelect({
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
