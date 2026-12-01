// The session replay's engine-free controller: playback, live follow (ADR 0035),
// actor markers, the live backdrop refresh and the floating labels. It draws
// through a `ReplayRenderer`, so the same replay runs on Babylon Lite and on the
// core fallback (ADR 0056). Loaded with the backend, never in the initial bundle.

import { ReplayPlayer } from "@uptimizr/replay";
import type { AnyEvent } from "@uptimizr/schema";

import type { LiveEvent } from "../../../live";
import {
  countSeparatePulses,
  createLiveFrontier,
  createLiveRayScheduler,
  type LiveEventLike,
} from "../../lib/liveIngest";
import type { Vec3Tuple } from "../../lib/panelScene";
import { mergeSceneProxies } from "../../lib/sceneProxies";
import {
  ACTOR_COLORS,
  actorKey,
  actorTracks,
  addEvent,
  cameraPose,
  declutterLabels,
  findActorPos,
  findCameraAt,
  GLOW_MS,
  labelAnchor,
  labelMatches,
  LIVE_BACKDROP_REFRESH_MS,
  markerSizing,
  movingActorFilter,
  orbitFraming,
  overlayAt,
  persistentMarks,
  ProxySet,
  rootOf,
  sessionBounds,
  type ActorSample,
  type InteractionRay,
  type LabelCandidate,
  type ReplayEventLike,
} from "./model";
import { buildTimeline } from "./timeline";
import type { ActorMarker, LoadedModel, ReplayRenderer, ReplaySceneInputs } from "./types";

/** The built replay, as the view drives it. */
export interface ReplayScene {
  togglePlay(): void;
  seek(ms: number): void;
  /** Snap back to the live edge and follow it again. */
  jumpToLive(): void;
  /** Feed one streamed live event (ADR 0035). */
  ingestLive(event: LiveEvent): void;
  /** The view state changed (filter, view mode, labels): redraw. */
  invalidate(): void;
  zoom(factor: number): void;
  /** Load a model as the backdrop, hiding the proxy boxes. Resolves its mesh count. */
  loadModel(file: File): Promise<number>;
  /** Remove the loaded model and bring the proxy boxes back. */
  removeModel(): void;
  dispose(): void;
}

interface Marker {
  /** The actor root (also its label). */
  key: string;
  handle: ActorMarker;
  /** The driving track. */
  samples: ActorSample[];
  /** Which captured key currently drives the marker. */
  driveKey: string;
  /** Where it was last drawn, `null` while hidden. */
  position: Vec3Tuple | null;
}

/** Build the replay on `renderer`. On a throw the caller disposes the renderer. */
export function createReplayScene(
  renderer: ReplayRenderer,
  inputs: ReplaySceneInputs,
): ReplayScene {
  const { canvas, api, data, isLive, state, callbacks: cb } = inputs;
  const { tracks } = data;
  const { rays, cameraSamples, sorted, baseTs } = tracks;
  let disposed = false;
  let dirty = true;
  let model: LoadedModel | null = null;
  let highlighted: string | null = null;

  // --- scene proxy (ADR 0014): one wireframe box per mesh AABB ------------------
  const proxies = new ProxySet(movingActorFilter(tracks.actorSamples.keys()));
  for (const m of data.proxyMeshes) proxies.add(m);
  const publishProxies = () => {
    renderer.setProxyBoxes(proxies.meshes);
    cb.onProxyLabels(proxies.meshes.map((m) => m.name));
  };
  publishProxies();

  // A live session keeps entering new areas after the first paint, but the
  // whole-building backdrop was fetched once. While live, re-merge every active
  // area's proxy now and then and add boxes for sections that just appeared. The
  // camera keeps following the avatar: nothing is re-framed.
  const refreshLiveBackdrop = async (): Promise<void> => {
    const merged = await mergeSceneProxies(api, { since: data.sinceTs - 1 }).catch(() => null);
    if (disposed || !merged) return;
    let added = false;
    for (const m of merged) if (proxies.add(m)) added = true;
    if (!added) return;
    publishProxies();
    dirty = true;
  };

  // --- actor markers (ADR 0027 / 0033): one per actor root ----------------------
  const markers: Marker[] = [];
  const markerByRoot = new Map<string, Marker>();
  const createMarker = (root: string, driveKey: string, samples: ActorSample[]): Marker => {
    const handle = renderer.addActorMarker(ACTOR_COLORS[markers.length % ACTOR_COLORS.length]!);
    handle.place(null);
    const marker: Marker = { key: root, handle, samples, driveKey, position: null };
    markers.push(marker);
    markerByRoot.set(root, marker);
    return marker;
  };
  for (const t of actorTracks(tracks.actorSamples)) createMarker(t.root, t.driveKey, t.samples);
  cb.onActorLabels(markers.map((m) => m.key));

  // Route one live sample to its root's marker, creating it on first sight. A
  // child sample drives the marker only until the bare-root track appears.
  const ingestActorSample = (key: string, sample: ActorSample): void => {
    const root = rootOf(key);
    let marker = markerByRoot.get(root);
    if (!marker) {
      marker = createMarker(root, key, []);
      cb.onActorLabels(markers.map((m) => m.key));
    }
    if (key === marker.driveKey) {
      marker.samples.push(sample);
    } else if (key === root && marker.driveKey !== root) {
      marker.driveKey = root;
      marker.samples = [sample];
    }
  };

  // --- framing and marker size --------------------------------------------------
  const bounds = sessionBounds(tracks, data.proxyMeshes);
  let framed = false;
  // Framed exactly once, so streaming updates never fight the viewer's orbit.
  const frame = (): void => {
    if (framed || bounds.empty) return;
    renderer.frameOrbit(orbitFraming(bounds));
    framed = true;
  };
  frame();
  const { markerScale, coneReach } = markerSizing(bounds.span);
  renderer.setMarkerScale(markerScale);

  // --- playback state -----------------------------------------------------------
  let progress = 0;
  let durationMs = sorted.length > 0 ? sorted[sorted.length - 1]!.ts - baseTs : 0;
  let liveEdge = durationMs;
  let following = false;
  let playing = false;
  const setFollowing = (v: boolean) => {
    following = v;
    cb.onFollowing(v);
  };
  const setPlaying = (v: boolean) => {
    playing = v;
    cb.onPlaying(v);
  };
  const setProgress = (ms: number) => {
    progress = ms;
    cb.onProgress(ms);
  };

  // --- drawing ------------------------------------------------------------------
  let lastRendered = -1;
  const redrawAt = (elapsed: number): boolean => {
    if (!dirty && elapsed === lastRendered) return false;
    const filterChanged = dirty;
    dirty = false;
    lastRendered = elapsed;
    const hidden = state.hidden();
    if (filterChanged) renderer.setPersistentMarks(persistentMarks(rays, hidden, markerScale));

    const sample = hidden.has("camera_sample") ? null : findCameraAt(cameraSamples, elapsed);
    renderer.setCamera(sample ? cameraPose(sample, coneReach) : null, state.view() === "follow");

    const actorsHidden = hidden.has("node_transform");
    for (const m of markers) {
      m.position = actorsHidden ? null : findActorPos(m.samples, elapsed);
      m.handle.place(m.position);
    }

    // Following live, a ray pulses from when it arrived (see `arrivedAt`);
    // scrubbing, or a historical replay, places it at its own timestamp.
    const liveFollow = isLive && following;
    const shownAt = (r: InteractionRay): number =>
      liveFollow && r.arrivedAt !== undefined ? r.arrivedAt : r.at;
    const overlay = overlayAt(rays, elapsed, hidden, markerScale, shownAt);
    // Publish what has been drawn, for tests and embedders that can't read the
    // canvas: the click rays that have started to play, and how many separate
    // pulses they made (clicks within half a glow of each other read as one).
    const shownText = String(overlay.clickStarts.length);
    if (canvas.dataset.clickRaysShown !== shownText) {
      canvas.dataset.clickRaysShown = shownText;
      canvas.dataset.clickPulsesShown = String(
        countSeparatePulses(overlay.clickStarts, GLOW_MS / 2),
      );
    }
    renderer.setTrails(overlay.rays, overlay.hits);
    renderer.setGlow(overlay.glow);
    if (overlay.activeMesh !== highlighted) {
      highlighted = overlay.activeMesh;
      cb.onHighlightedMesh(highlighted);
    }
    return true;
  };

  // --- live follow (ADR 0035) ---------------------------------------------------
  // A live timeline grows as events arrive, which the fixed-duration ReplayPlayer
  // can't represent, so live drives the playhead from the frame clock and appends
  // events into the same tracks the historical path uses.
  const frontier = createLiveFrontier(sorted as unknown as LiveEventLike[]);
  const scheduler = createLiveRayScheduler(() => progress);
  const timelineEvents = sorted.map((e) => ({ type: e.type, ts: e.ts }));
  let lastTimelineBuild = 0;

  const ingestLive = (ev: LiveEvent): void => {
    if (disposed || !frontier.accept(ev)) return;
    const e = ev as unknown as ReplayEventLike;
    const at = e.ts - baseTs;
    if (at > durationMs) durationMs = at;
    timelineEvents.push({ type: e.type, ts: e.ts });

    if (e.type === "node_transform") {
      // Routed to the markers directly: their tracks are the extracted arrays.
      const key = actorKey(e);
      const p = e.position;
      if (key !== null && Array.isArray(p)) {
        const position: Vec3Tuple = [Number(p[0]), Number(p[1]), Number(p[2])];
        ingestActorSample(key, { at, position });
        bounds.grow(position);
      }
    } else {
      const kind = addEvent(tracks, e, (type, t) =>
        type === "pointer_click" ? scheduler.click(t) : scheduler.pick(t),
      );
      if (kind === "camera") {
        bounds.grow(tracks.latestCamera!);
        frame();
      } else if (kind === "ray") {
        bounds.grow(rays[rays.length - 1]!.hit);
        dirty = true;
      }
    }

    // Rebuild the timeline strip at most ~4×/s; live batches are seconds apart.
    const now = performance.now();
    if (now - lastTimelineBuild > 250) {
      lastTimelineBuild = now;
      cb.onTimeline(buildTimeline(timelineEvents, baseTs, Math.max(1, durationMs)));
    }
    if (following && at > progress) progress = at;
  };

  let player: ReplayPlayer | null = null;
  let liveBackdropTimer: ReturnType<typeof setInterval> | null = null;
  if (isLive) {
    // The frame clock owns the playhead. Start pinned to the live edge, following.
    setFollowing(true);
    setPlaying(false);
    cb.onDuration(durationMs);
    setProgress(durationMs);
    cb.onTimeline(buildTimeline(timelineEvents, baseTs, Math.max(1, durationMs)));
    redrawAt(durationMs);
    liveBackdropTimer = setInterval(() => void refreshLiveBackdrop(), LIVE_BACKDROP_REFRESH_MS);
  } else {
    // Drawing follows the playhead time alone, so the driver has nothing to apply.
    const driver = { reset() {}, apply() {} };
    player = new ReplayPlayer(sorted as unknown as AnyEvent[], driver, {
      onProgress: (elapsed) => {
        if (!disposed) setProgress(elapsed);
      },
      onComplete: () => {
        if (!disposed) setPlaying(false);
      },
    });
    cb.onDuration(player.durationMs);
    cb.onTimeline(buildTimeline(sorted, baseTs, player.durationMs));
    player.update(0);
    redrawAt(0);
  }

  // --- floating labels ----------------------------------------------------------
  // Each label is projected from its anchor after every drawn frame. The DOM is
  // driven directly (no React state per frame); labels behind the camera hide.
  const labelSizes = new Map<HTMLElement, { w: number; h: number }>();
  const measure = (el: HTMLElement): { w: number; h: number } => {
    const cached = labelSizes.get(el);
    if (cached) return cached;
    const size = { w: el.offsetWidth || 60, h: el.offsetHeight || 16 };
    if (el.offsetWidth > 0) labelSizes.set(el, size);
    return size;
  };
  const positionLabels = (): void => {
    if (!state.showLabels()) return;
    const cands: (LabelCandidate & { el: HTMLElement })[] = [];
    const consider = (
      el: HTMLElement | null | undefined,
      at: Vec3Tuple | null,
      name: string,
      liftPct: number,
    ) => {
      if (!el) return;
      const p = at ? renderer.project(at) : null;
      if (!p?.visible) {
        el.style.opacity = "0";
        return;
      }
      cands.push({
        el,
        x: p.x,
        y: p.y,
        ...measure(el),
        liftPct,
        highlighted: labelMatches(highlighted, name),
      });
    };
    const proxyEls = state.proxyLabelEls();
    proxies.meshes.forEach((m, i) => consider(proxyEls[i], labelAnchor(m), m.name, 140));
    const actorEls = state.actorLabelEls();
    markers.forEach((m, i) => consider(actorEls[i], m.position, m.key, 180));
    const nudges = declutterLabels(cands);
    cands.forEach((c, i) => {
      c.el.style.opacity = "1";
      c.el.style.zIndex = c.highlighted ? "10" : "";
      c.el.style.transform = `translate(${c.x}px, ${c.y + nudges[i]!}px) translate(-50%, -${c.liftPct}%)`;
    });
  };

  // --- frame loop ---------------------------------------------------------------
  let lastTick = performance.now();
  let lastDurationPush = 0;
  renderer.start({
    beforeFrame(now) {
      if (isLive) {
        const dt = now - lastTick;
        lastTick = now;
        if (following) {
          // Free-run at the live edge so trails fade in real time; the edge (and
          // duration) grow with the wall clock between event batches.
          const p = progress + dt;
          if (p > durationMs) durationMs = p;
          liveEdge = durationMs;
          setProgress(p);
          if (now - lastDurationPush > 250) {
            lastDurationPush = now;
            cb.onDuration(durationMs);
          }
        } else if (playing) {
          // Hold at the edge: a live session never "completes".
          setProgress(Math.min(progress + dt, durationMs));
        }
      }
      return redrawAt(progress);
    },
    afterRender: positionLabels,
  });

  return {
    togglePlay() {
      if (isLive) {
        // Pause or resume the frame clock, and leave follow mode.
        setFollowing(false);
        setPlaying(!playing);
        return;
      }
      if (!player) return;
      if (playing) player.pause();
      else player.play();
      setPlaying(!playing);
    },
    seek(ms) {
      // Scrubbing a live session reviews history: leave follow and pause.
      if (isLive) setFollowing(false);
      player?.pause();
      player?.seek(ms);
      setPlaying(false);
      setProgress(ms);
    },
    jumpToLive() {
      setFollowing(true);
      setPlaying(false);
      setProgress(liveEdge);
    },
    ingestLive,
    invalidate() {
      dirty = true;
    },
    zoom: (factor) => renderer.zoom(factor),
    async loadModel(file) {
      model?.dispose();
      model = null;
      const loaded = await renderer.loadModel(file);
      if (disposed) {
        loaded.dispose();
        throw new Error("The replay closed while the model loaded.");
      }
      model = loaded;
      renderer.setProxyBoxesVisible(false);
      dirty = true;
      return loaded.meshCount;
    },
    removeModel() {
      model?.dispose();
      model = null;
      renderer.setProxyBoxesVisible(true);
      dirty = true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (liveBackdropTimer) clearInterval(liveBackdropTimer);
      player?.pause();
      model?.dispose();
      model = null;
      renderer.dispose();
    },
  };
}
