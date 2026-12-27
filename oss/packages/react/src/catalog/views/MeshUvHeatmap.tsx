"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import type { HeatmapBin, MeshCount } from "../../api";
import { PointerHeatmapCanvas } from "../../panels/views";

/**
 * Per-mesh texture-space (UV) heatmap panel body (#149). A mesh `<select>` picks
 * one object; the view then self-fetches that mesh's UV-binned interaction heat
 * via `fetchHeatmap` and renders it on the shared {@link PointerHeatmapCanvas}
 * (UV space is a unit square, so the 2D pointer canvas fits exactly). Defaults to
 * the most-interacted mesh and re-fetches whenever the selection changes.
 */
export function MeshUvHeatmapView({
  meshes,
  gridSize,
  scope = "",
  fetchHeatmap,
}: {
  meshes: MeshCount[];
  gridSize: number;
  /** Names the filters `meshes` is for. It stays the same across a live refresh. */
  scope?: string;
  /** Reads one mesh's bins. `signal` aborts when the selection or the data moves on. */
  fetchHeatmap: (mesh: string, signal: AbortSignal) => Promise<HeatmapBin[]>;
}) {
  const options = useMemo(() => meshes.filter((m) => m.mesh), [meshes]);
  const [selected, setSelected] = useState<string>(options[0]?.mesh ?? "");
  /** The last answer, with what it was asked for. */
  const [result, setResult] = useState<{
    mesh: string;
    meshes: MeshCount[];
    scope: string;
    bins: HeatmapBin[];
    error: string | null;
  } | null>(null);

  // Hold the fetcher in a ref so its (per-render) identity never drives the
  // fetch effect — otherwise the inline `fetchHeatmap` closure the host passes
  // would re-run the effect on every render and make the panel flicker under
  // live updates.
  const fetchRef = useRef(fetchHeatmap);
  fetchRef.current = fetchHeatmap;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  // Keep the selection valid as the mesh list changes (filters/range switch).
  useEffect(() => {
    if (options.length === 0) {
      setSelected("");
    } else if (!options.some((m) => m.mesh === selected)) {
      setSelected(options[0]!.mesh);
    }
  }, [options, selected]);

  // Fetch the selected mesh's UV bins. Re-runs when the selection changes OR when
  // the mesh list refreshes (`meshes` gets a new reference on each live refetch),
  // so the heatmap stays current.
  useEffect(() => {
    if (!selected) return;
    const asked = { mesh: selected, meshes, scope: scopeRef.current };
    const controller = new AbortController();
    const { signal } = controller;
    fetchRef
      .current(selected, signal)
      .then((rows) => {
        if (!signal.aborted) setResult({ ...asked, bins: rows, error: null });
      })
      .catch((e: unknown) => {
        if (signal.aborted) return;
        const error = e instanceof Error ? e.message : "Failed to load heatmap";
        setResult({ ...asked, bins: [], error });
      });
    return () => controller.abort();
  }, [selected, meshes]);

  // The placeholder shows for another mesh, and for a mesh list that belongs to other
  // filters than the bins do. A live refresh swaps the new bins in place without
  // tearing the canvas down, so the panel doesn't flicker on the live dashboard.
  const current =
    result?.mesh === selected && (result.meshes === meshes || result.scope === scope)
      ? result
      : null;

  if (options.length === 0) {
    return <p className="text-sm text-muted">No mesh interactions in this range yet.</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-center gap-2 text-sm">
        <span className="text-muted">Mesh</span>
        <select
          className="rounded-md border border-edge bg-surface px-2 py-1"
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
        >
          {options.map((m) => (
            <option key={m.mesh} value={m.mesh}>
              {m.mesh} ({m.count})
            </option>
          ))}
        </select>
      </label>
      {/* As tall as the canvas, so the panel keeps its height. */}
      <div className="flex min-h-80 justify-center">
        {current == null ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : current.error ? (
          <p className="text-sm text-danger">{current.error}</p>
        ) : (
          <PointerHeatmapCanvas
            bins={current.bins}
            gridSize={gridSize}
            className="rounded-lg border border-edge"
          />
        )}
      </div>
    </div>
  );
}

export const MESH_UV_HEATMAP_TITLE = "Mesh UV heatmap";
export const MESH_UV_HEATMAP_SUBTITLE = "Texture-space attention on one mesh";
export const MESH_UV_HEATMAP_HELP =
  "Where on a mesh's surface (its UV/texture space) interactions concentrate. " +
  "Pick a mesh to see clicks, picks, and hovers binned across its unwrapped texture.";
