"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import type { CollectorApi } from "../../api";
import { useSessionTail } from "../../live-hooks";
import { mergeSceneProxies } from "../lib/sceneProxies";
import { usePanelScene } from "../render/usePanelScene";
import { ZoomButtons } from "../views/ZoomButtons";
import type { ReplayScene } from "./sessionReplay/controller";
import { extractTracks, labelMatches, type ReplayEventLike } from "./sessionReplay/model";
import {
  formatClock,
  shortLabel,
  TIMELINE_LANES,
  type TimelineLane,
} from "./sessionReplay/timeline";
import type { ReplayCallbacks, ReplayData, ReplaySceneInputs } from "./sessionReplay/types";

/** Shared empty set so a missing `hiddenTypes` prop is referentially stable. */
const EMPTY_HIDDEN: ReadonlySet<string> = new Set<string>();

/** The session's events and scene, fetched before any engine starts. */
type Fetched =
  | { status: "loading" }
  | { status: "empty" }
  | { status: "error"; message: string }
  | { status: "ready"; data: ReplayData };

/** Fetch a session's events and the scene proxy over its time window. */
async function loadReplayData(api: CollectorApi, sessionId: string): Promise<ReplayData | null> {
  const events = (await api.sessionEvents(sessionId)) as unknown as ReplayEventLike[];
  const tracks = extractTracks(events);
  if (!tracks) return null;
  // Show the WHOLE registered scene (every active area's proxy merged) as the
  // backdrop, so the full multi-level world is always present instead of
  // appearing area by area as the avatar crosses invisible section boxes (ADR
  // 0040 §5). The area listing is bounded to the session's own time window.
  const sinceTs = tracks.baseTs;
  const untilTs = tracks.sorted[tracks.sorted.length - 1]!.ts;
  const proxyMeshes = await mergeSceneProxies(api, { since: sinceTs - 1, until: untilTs + 1 });
  return { tracks, proxyMeshes, sinceTs };
}

/**
 * Color-coded event-timeline overview rendered beneath the scrubber. Each lane is
 * a channel of events; ticks mark when events fired. The whole strip is
 * click-to-seek and shows a shared playhead synced to the scrubber.
 */
function EventTimeline({
  lanes,
  duration,
  progress,
  onSeek,
  hiddenTypes,
}: {
  lanes: TimelineLane[];
  duration: number;
  progress: number;
  onSeek: (ms: number) => void;
  hiddenTypes: ReadonlySet<string>;
}) {
  // A lane is shown while at least one of its member event types is still visible.
  const visibleLanes = lanes.filter((lane) => {
    const cfg = TIMELINE_LANES.find((l) => l.key === lane.key);
    if (!cfg) return true;
    for (const t of cfg.types) if (!hiddenTypes.has(t)) return true;
    return false;
  });
  if (visibleLanes.length === 0) return null;
  const playheadPct = `${Math.min(100, Math.max(0, (progress / Math.max(1, duration)) * 100))}%`;
  const seekFromClient = (clientX: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (clientX - rect.left) / (rect.width || 1)));
    onSeek(frac * duration);
  };
  return (
    <div className="mt-4">
      <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-fg-muted">
        {visibleLanes.map((lane) => (
          <span key={lane.key} className="inline-flex items-center gap-1">
            <span
              aria-hidden
              className="inline-block h-2 w-2 rounded-sm"
              style={{ backgroundColor: lane.color }}
            />
            {lane.label}
            <span className="tabular-nums text-fg-muted">({lane.marks.length})</span>
          </span>
        ))}
      </div>
      <button
        type="button"
        aria-label="Event timeline — click to seek"
        className="relative block w-full cursor-pointer select-none rounded-md border border-edge bg-ink/60 p-1.5 text-left"
        onClick={(e) => seekFromClient(e.clientX, e.currentTarget)}
      >
        <div className="flex flex-col gap-1">
          {visibleLanes.map((lane) => (
            <div key={lane.key} className="relative h-2.5 rounded-sm bg-white/5">
              {lane.marks.map((m, i) => (
                <span
                  key={i}
                  aria-hidden
                  className="pointer-events-none absolute top-0 h-full w-px"
                  style={{ left: `${m * 100}%`, backgroundColor: lane.color, opacity: 0.85 }}
                />
              ))}
            </div>
          ))}
        </div>
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-1 w-px bg-saffron"
          style={{ left: playheadPct }}
        />
      </button>
    </div>
  );
}

/**
 * Per-session replay scrubber. Loads the captured event stream and re-drives a
 * birdview timeline overlay in a neutral reference scene (grid + scene proxy):
 * the recorded camera's origin, gaze and field of view, recent origin→hit
 * interaction rays, and tracked scene actors.
 *
 * The scene renders on Babylon Lite (WebGPU), or on Babylon core over WebGL where
 * there is no WebGPU adapter (ADR 0056). Either engine is a dynamic import, so it
 * never runs during SSR and stays out of the main dashboard chunk. Chrome copy
 * (title/subtitle) lives in the engine-free `../views3d/labels` module so the
 * catalog can describe this panel without importing the view.
 */
export function SessionReplayView({
  api,
  sessionId,
  hiddenTypes,
  isLive = false,
}: {
  api: CollectorApi;
  sessionId: string;
  /** Event types to hide from the 3D overlay + timeline (driven by the inspector). */
  hiddenTypes?: ReadonlySet<string>;
  /**
   * When the session is currently live (present in the presence roster), the
   * replay tails `/api/v1/live/sessions/:id` and follows the live edge with a
   * growing timeline (ADR 0035). Defaults to historical-only.
   */
  isLive?: boolean;
}) {
  const [fetched, setFetched] = useState<Fetched>({ status: "loading" });
  const [duration, setDuration] = useState(0);
  const [progress, setProgress] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [timeline, setTimeline] = useState<TimelineLane[]>([]);
  const [proxyLabels, setProxyLabels] = useState<string[]>([]);
  const [actorLabels, setActorLabels] = useState<string[]>([]);
  const [showLabels, setShowLabels] = useState(true);
  // True while the playhead is pinned to the growing live edge (ADR 0035).
  const [following, setFollowing] = useState(false);
  // Camera view mode: "birdview" orbits the scene; "follow" sees through the
  // recorded user's camera (ADR 0035).
  const [view, setView] = useState<"birdview" | "follow">("birdview");
  // Mesh hit by the most recent active interaction ray (drives the label highlight).
  const [highlightedMesh, setHighlightedMesh] = useState<string | null>(null);
  // Scene backdrop (issue #80): a viewer can load a `.glb` to replace the
  // wireframe proxy boxes with the real model and re-drive the session over it.
  const [modelLoaded, setModelLoaded] = useState(false);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelStatus, setModelStatus] = useState<string | null>(null);
  const modelInputRef = useRef<HTMLInputElement | null>(null);

  // What the scene reads every frame, mirrored into refs so a change never
  // rebuilds it: the overlay filter, the view mode, the labels toggle, and the
  // floating label elements (positioned by the scene, not by React).
  const hiddenRef = useRef<ReadonlySet<string>>(hiddenTypes ?? EMPTY_HIDDEN);
  const viewRef = useRef(view);
  const showLabelsRef = useRef(showLabels);
  const labelElsRef = useRef<(HTMLDivElement | null)[]>([]);
  const actorLabelElsRef = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    let cancelled = false;
    setFetched({ status: "loading" });
    setPlaying(false);
    setFollowing(false);
    setDuration(0);
    setProgress(0);
    setTimeline([]);
    loadReplayData(api, sessionId).then(
      (data) => {
        if (!cancelled) setFetched(data ? { status: "ready", data } : { status: "empty" });
      },
      (err: unknown) => {
        if (cancelled) return;
        setFetched({
          status: "error",
          message: err instanceof Error ? err.message : "Failed to load replay.",
        });
      },
    );
    return () => {
      cancelled = true;
    };
    // A live session refetches when it ends, so the replay holds every event.
  }, [api, sessionId, isLive]);

  const data = fetched.status === "ready" ? fetched.data : null;
  const callbacks = useMemo<ReplayCallbacks>(
    () => ({
      onProgress: setProgress,
      onDuration: setDuration,
      onPlaying: setPlaying,
      onFollowing: setFollowing,
      onTimeline: setTimeline,
      onProxyLabels: setProxyLabels,
      onActorLabels: setActorLabels,
      onHighlightedMesh: setHighlightedMesh,
    }),
    [],
  );

  const {
    canvasRef,
    canvasKey,
    sceneRef,
    phase: scenePhase,
    error: sceneError,
  } = usePanelScene<ReplaySceneInputs, ReplayScene>({
    enabled: data !== null,
    load: async (backend) => {
      const [{ createReplayScene }, { buildReplayRenderer }] = await Promise.all([
        import("./sessionReplay/controller"),
        backend === "lite"
          ? import("./sessionReplay/sceneLite")
          : import("./sessionReplay/sceneCore"),
      ]);
      return async (inputs) => {
        const renderer = await buildReplayRenderer(inputs);
        try {
          return createReplayScene(renderer, inputs);
        } catch (err) {
          renderer.dispose();
          throw err;
        }
      };
    },
    inputs: (canvas) => ({
      canvas,
      inputTarget: canvas.parentElement ?? canvas,
      api,
      data: data!,
      isLive,
      state: {
        hidden: () => hiddenRef.current,
        view: () => viewRef.current,
        showLabels: () => showLabelsRef.current,
        proxyLabelEls: () => labelElsRef.current,
        actorLabelEls: () => actorLabelElsRef.current,
      },
      callbacks,
    }),
    errorMessage: "Failed to load replay.",
    deps: [data, isLive],
    onTeardown: () => {
      // A loaded model goes with the scene; the rebuilt one starts clean.
      labelElsRef.current = [];
      actorLabelElsRef.current = [];
      setProxyLabels([]);
      setActorLabels([]);
      setHighlightedMesh(null);
      setModelLoaded(false);
      setModelLoading(false);
      setModelStatus(null);
    },
  });

  const phase =
    fetched.status === "ready" ? scenePhase : fetched.status === "error" ? "error" : fetched.status;
  const error = fetched.status === "error" ? fetched.message : sceneError;

  // Mirror the view state into refs and redraw, so a toggle applies while paused.
  useEffect(() => {
    hiddenRef.current = hiddenTypes ?? EMPTY_HIDDEN;
    viewRef.current = view;
    showLabelsRef.current = showLabels;
    sceneRef.current?.invalidate();
  }, [hiddenTypes, view, showLabels, sceneRef]);

  const togglePlay = useCallback(() => sceneRef.current?.togglePlay(), [sceneRef]);
  const onSeek = useCallback((value: number) => sceneRef.current?.seek(value), [sceneRef]);
  // Snap the playhead back to the growing live edge and resume following.
  const jumpToLive = useCallback(() => sceneRef.current?.jumpToLive(), [sceneRef]);

  // Tail the per-session live stream once the scene is built, feeding each event
  // into the scene. `gated` surfaces the retention 403 (ADR 0032).
  const { gated: liveGated } = useSessionTail(
    api,
    sessionId,
    isLive && phase === "ready",
    (event) => sceneRef.current?.ingestLive(event),
    () => {
      /* The live frontier dedupes the connect-time backfill; nothing to reset. */
    },
  );

  const meshMatches = useCallback(
    (name: string) => labelMatches(highlightedMesh, name),
    [highlightedMesh],
  );

  // Load a `.glb`/`.gltf` as the birdview backdrop and re-drive the session over
  // it (issue #80). The real model replaces the wireframe proxy boxes. The glTF
  // loader is heavy, so it loads only when the viewer actually picks a model.
  const onModelFile = useCallback(
    async (file: File) => {
      const scene = sceneRef.current;
      if (!scene) return;
      setModelLoading(true);
      setModelStatus(`Loading ${file.name}…`);
      try {
        const meshCount = await scene.loadModel(file);
        if (sceneRef.current !== scene) return; // scene rebuilt mid-load
        setModelLoaded(true);
        setModelStatus(`Loaded ${file.name} (${meshCount} meshes).`);
      } catch (err) {
        if (sceneRef.current !== scene) return;
        setModelStatus(err instanceof Error ? err.message : "Could not load model.");
      } finally {
        setModelLoading(false);
      }
    },
    [sceneRef],
  );

  const onPickModel = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      // Reset the input so picking the same file again still fires `change`.
      e.target.value = "";
      if (file) void onModelFile(file);
    },
    [onModelFile],
  );

  // Remove the loaded model and bring the wireframe proxy boxes back.
  const onRemoveModel = useCallback(() => {
    sceneRef.current?.removeModel();
    setModelLoaded(false);
    setModelStatus(null);
  }, [sceneRef]);

  return (
    <>
      <div className="relative">
        <canvas
          key={canvasKey}
          ref={canvasRef}
          className="aspect-video w-full rounded-lg border border-edge bg-ink"
        />
        {/* Proxy-mesh AABB labels — positioned per-frame by the render loop. */}
        <div
          className={`pointer-events-none absolute inset-0 overflow-hidden ${
            showLabels ? "" : "hidden"
          }`}
        >
          {proxyLabels.map((name, i) => (
            <div
              key={name}
              title={name}
              ref={(el) => {
                if (el) labelElsRef.current[i] = el;
              }}
              className={`absolute left-0 top-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium opacity-0 transition-colors ${
                meshMatches(name)
                  ? "bg-amber/30 text-white ring-2 ring-amber shadow-lg shadow-amber/30"
                  : "bg-ink/80 text-saffron ring-1 ring-amber/30"
              }`}
            >
              {shortLabel(name)}
            </div>
          ))}
          {actorLabels.map((name, i) => (
            <div
              key={`actor-${name}`}
              title={name}
              ref={(el) => {
                if (el) actorLabelElsRef.current[i] = el;
              }}
              className={`absolute left-0 top-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium opacity-0 transition-colors ${
                meshMatches(name)
                  ? "bg-fuchsia-400/30 text-white ring-2 ring-fuchsia-300 shadow-lg shadow-fuchsia-500/30"
                  : "bg-ink/80 text-fuchsia-300 ring-1 ring-fuchsia-400/30"
              }`}
            >
              {shortLabel(name)}
            </div>
          ))}
        </div>
        {phase === "ready" && (proxyLabels.length > 0 || actorLabels.length > 0) ? (
          <button
            type="button"
            onClick={() => setShowLabels((v) => !v)}
            className="absolute left-3 top-3 rounded-md border border-edge bg-ink/80 px-2 py-1 text-xs font-medium text-fg transition hover:bg-ink hover:text-white"
            aria-pressed={showLabels ? "true" : "false"}
          >
            {showLabels ? "Hide labels" : "Show labels"}
          </button>
        ) : null}
        {phase === "ready" && view === "birdview" ? (
          <ZoomButtons onZoom={(f) => sceneRef.current?.zoom(f)} />
        ) : null}
        {phase !== "ready" ? (
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-fg-muted">
            {phase === "loading"
              ? "Loading replay…"
              : phase === "empty"
                ? "No replayable events (raw retention may be disabled)."
                : phase === "error"
                  ? (error ?? "Replay unavailable.")
                  : null}
          </div>
        ) : null}
      </div>

      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          onClick={togglePlay}
          disabled={phase !== "ready"}
          className="rounded-md bg-amber px-3 py-1.5 text-sm font-medium text-ink transition hover:bg-ember disabled:opacity-40"
        >
          {playing ? "Pause" : "Play"}
        </button>
        {isLive ? (
          <button
            type="button"
            onClick={jumpToLive}
            disabled={phase !== "ready"}
            aria-pressed={following ? "true" : "false"}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium transition disabled:opacity-40 ${
              following
                ? "bg-rose-500/20 text-rose-300 ring-1 ring-rose-400/40"
                : "border border-edge text-fg hover:bg-ink hover:text-white"
            }`}
          >
            <span
              className={`inline-block h-2 w-2 rounded-full ${
                following ? "animate-pulse bg-rose-400" : "bg-fg-muted"
              }`}
            />
            {following ? "LIVE" : "Resume live"}
          </button>
        ) : null}
        <div
          role="group"
          aria-label="Camera view"
          className="flex items-center rounded-md border border-edge p-0.5 text-xs font-medium"
        >
          <button
            type="button"
            onClick={() => setView("birdview")}
            disabled={phase !== "ready"}
            aria-pressed={view === "birdview" ? "true" : "false"}
            className={`rounded px-2 py-1 transition disabled:opacity-40 ${
              view === "birdview" ? "bg-amber text-ink" : "text-fg hover:text-white"
            }`}
          >
            Birdview
          </button>
          <button
            type="button"
            onClick={() => setView("follow")}
            disabled={phase !== "ready"}
            aria-pressed={view === "follow" ? "true" : "false"}
            className={`rounded px-2 py-1 transition disabled:opacity-40 ${
              view === "follow" ? "bg-amber text-ink" : "text-fg hover:text-white"
            }`}
          >
            Follow camera
          </button>
        </div>
        <span className="w-12 text-right font-mono text-xs tabular-nums text-fg-muted">
          {formatClock(progress)}
        </span>
        <input
          type="range"
          min={0}
          max={Math.max(1, duration)}
          step={50}
          value={Math.min(progress, duration)}
          onChange={(e) => onSeek(Number(e.target.value))}
          disabled={phase !== "ready"}
          className="flex-1 accent-amber"
        />
        <span className="w-12 font-mono text-xs tabular-nums text-fg-muted">
          {formatClock(duration)}
        </span>
      </div>

      {phase === "ready" ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {/* Scene backdrop (issue #80): load a real model to replace the wireframe
              AABB proxy boxes and re-drive the session over it. */}
          <input
            ref={modelInputRef}
            type="file"
            accept=".glb,.gltf,model/gltf-binary,model/gltf+json"
            onChange={onPickModel}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => modelInputRef.current?.click()}
            disabled={modelLoading}
            className="rounded-md border border-edge bg-ink/80 px-2.5 py-1.5 text-xs font-medium text-fg transition hover:bg-ink hover:text-white disabled:opacity-40"
          >
            {modelLoading
              ? "Loading model…"
              : modelLoaded
                ? "Replace model (.glb)"
                : "Load model (.glb)"}
          </button>
          {modelLoaded ? (
            <button
              type="button"
              onClick={onRemoveModel}
              disabled={modelLoading}
              className="rounded-md border border-edge px-2.5 py-1.5 text-xs font-medium text-fg transition hover:bg-ink hover:text-white disabled:opacity-40"
            >
              Remove model
            </button>
          ) : null}
          {modelStatus ? (
            <span className="text-xs text-fg-muted" role="status">
              {modelStatus}
            </span>
          ) : (
            <span className="text-xs text-fg-muted">
              Load a glTF model to replace the wireframe boxes with your real scene.
            </span>
          )}
        </div>
      ) : null}

      {phase === "ready" ? (
        <EventTimeline
          lanes={timeline}
          duration={duration}
          progress={progress}
          onSeek={onSeek}
          hiddenTypes={hiddenTypes ?? EMPTY_HIDDEN}
        />
      ) : null}
      {isLive && liveGated && phase === "ready" ? (
        <p className="mt-2 text-xs text-fg-muted">
          Live follow is unavailable — raw session retention is disabled on the collector.
        </p>
      ) : null}
    </>
  );
}
