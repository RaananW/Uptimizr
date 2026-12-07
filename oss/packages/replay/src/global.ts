/**
 * Global (IIFE) entry for `@uptimizr/replay` — exposes `window.UptimizrReplay`
 * for `<script>`-tag use (e.g. on playground.babylonjs.com), mirroring the
 * collector's `window.Uptimizr`.
 *
 * Unlike the npm entry (where `@babylonjs/core` is a peer dependency the host app
 * provides), this build bundles the small `Vector3` and `Quaternion` values the
 * Babylon driver constructs to push poses. The host page's Babylon still owns the
 * scene and only reads their components, so a separately bundled copy is
 * interchangeable. Never compare host objects with `instanceof` here.
 */
import type { Scene } from "@babylonjs/core";
import {
  createBabylonReplayDriver,
  replaySession,
  type BabylonReplayDriverOptions,
  type BabylonReplaySessionOptions,
} from "./drivers/babylon.js";
import { takenCameras } from "./drivers/babylonCamera.js";
import {
  loadSceneBackdropWith,
  type BackdropAssetContainer,
  type SceneBackdrop,
} from "./drivers/backdrop.js";
import { notifyHost } from "./drivers/callbacks.js";
import { fetchSessionEvents, fetchSessionEventsStream } from "./fetchSession.js";
import { ReplayPlayer } from "./player.js";
import type { ReplaySession } from "./session.js";
import { createCollectorSource } from "./source/collectorSource.js";
import type { CollectorSourceOptions, ReplaySource } from "./source/types.js";
import type { ReplayHandle } from "./types.js";

/**
 * The options of `replaySession`, with those of its `source` next to them: `endpoint`, `sessionId`
 * and `apiKey` or `getToken`. Plus the ones below.
 */
export type ReplayInSceneOptions = CollectorSourceOptions &
  Omit<BabylonReplaySessionOptions, "source" | "onError"> & {
    /**
     * Optional asset to load into the scene as a **backdrop** (URL or `File`) before
     * replay starts — e.g. a `.glb` to re-drive the recorded session over. The host
     * page's Babylon owns the scene, so this build does **not** bundle a glTF
     * `SceneLoader`; it reuses the page's loader. Provide one via `loadBackdrop`,
     * or expose Babylon globally (`window.BABYLON` with `LoadAssetContainerAsync`).
     * If no loader can be found, a warning is logged and replay continues without a
     * backdrop. `dispose()` removes it.
     */
    backdropUrl?: string | File;
    /**
     * Force a loader plugin when `backdropUrl` has no recognizable extension
     * (e.g. a `blob:`/`data:` URL). Pass `".glb"`/`".gltf"`.
     */
    backdropPluginExtension?: string;
    /**
     * Custom backdrop loader. Receives the `backdropUrl`, the `scene`, and the
     * resolved plugin extension, and must resolve a Babylon `AssetContainer` (not yet
     * added to the scene). Overrides the `window.BABYLON` auto-detection.
     */
    loadBackdrop?: (
      source: string | File,
      scene: Scene,
      pluginExtension: string | undefined,
    ) => Promise<BackdropAssetContainer>;
    /**
     * Per captured `runtime_error` event. It is not the `onError` of `replaySession`: when
     * following fails for good, `onStatus` gets `"idle"` and the console the reason.
     */
    onError?: BabylonReplayDriverOptions["onError"];
    /** Progress callback (clamped elapsed and total duration, in ms). */
    onProgress?: (elapsedMs: number, durationMs: number) => void;
    /** Called when playback reaches the end. */
    onComplete?: () => void;
    /** Log each step (fetch, event counts, play, live connection, complete) to the console. */
    debug?: boolean;
  };

const LOG_PREFIX = "[UptimizrReplay]";

/**
 * Fetch a captured session from the collector and play it back in `scene`,
 * starting immediately: `replaySession` for a page without a bundler. The collector
 * must have raw-session retention enabled for the session-events endpoint to return
 * data (ADR 0003).
 *
 * Your user can move the camera whenever nothing plays: while the replay is paused, and after it has
 * stopped or completed. `replaySession` keeps it until `dispose()`, but a caller of this function
 * may never dispose.
 *
 * The common "nothing happens" causes — an empty session, a session with no
 * `camera_sample` events, or a scene with no active camera — are surfaced as console
 * warnings, and a failed fetch as an error. `debug: true` logs every step.
 */
export async function replayInScene(options: ReplayInSceneOptions): Promise<ReplaySession> {
  const { endpoint, sessionId, signal, onError, onEvent, onProgress, onComplete } = options;
  const log = (...args: unknown[]): void => {
    if (options.debug) console.info(LOG_PREFIX, ...args);
  };

  let events = 0;
  let cameraSamples = 0;
  let malformed = 0;
  let backdrop: SceneBackdrop | undefined;
  signal?.addEventListener("abort", () => backdrop?.dispose(), { once: true });

  const collector = createCollectorSource({
    ...options,
    onMalformedLine: options.onMalformedLine ?? ((count) => (malformed = count)),
  });
  const source: ReplaySource = {
    ...collector,
    async *backfill() {
      log(`fetching session "${sessionId}" from ${endpoint}`);
      try {
        for await (const event of collector.backfill()) {
          events += 1;
          if (event.type === "camera_sample") cameraSamples += 1;
          yield event;
        }
      } catch (err) {
        // Surface fetch failures (e.g. 403 when raw retention is disabled, 401 for a
        // bad key) instead of letting them vanish into an unhandled rejection.
        if (!signal?.aborted) console.error(`${LOG_PREFIX} failed to fetch session events:`, err);
        throw err;
      }
      if (malformed > 0) {
        console.warn(
          `${LOG_PREFIX} skipped ${malformed} malformed event line(s) while streaming the session.`,
        );
      }
      // Here, because playback starts when the backfill is done. So the model is there from the first
      // event on, and isn't loaded for a session that can't be read.
      if (signal?.aborted) return;
      backdrop = await loadBackdropFromHost(options, log);
      if (signal?.aborted) backdrop?.dispose();
    },
    follow(onEvents, hooks) {
      // Wait until the caller has the session: one that is already over may complete at once.
      let stop = (): void => clearTimeout(timer);
      const timer = setTimeout(() => (stop = collector.follow(onEvents, hooks)));
      return () => stop();
    },
  };

  let session: ReplaySession;
  try {
    session = await replaySession({
      ...options,
      source,
      onError: undefined,
      onEvent: (event) => notifyHost({ onError, onEvent }, event, "left"),
      onStatus(status) {
        log(`live connection: ${status}`);
        options.onStatus?.(status);
      },
    });
  } catch (err) {
    backdrop?.dispose();
    throw err;
  }
  log(
    `loaded ${events} events (${cameraSamples} camera_sample), ` +
      `duration ${Math.round(session.durationMs)}ms — ` +
      (session.mode === "follow" ? "following live" : `playing at ${session.speed}x`),
  );

  const camera = takenCameras.get(session);
  const shareCamera = (): void => camera?.setHostControl(!session.isPlaying);
  shareCamera(); // an empty session doesn't play
  if (onProgress) session.on("progress", onProgress);
  session.on("complete", () => {
    shareCamera();
    log("playback complete");
    onComplete?.();
  });

  const { play, pause, stop, goLive, dispose } = session;
  const thenShareCamera = (control: () => void) => (): void => {
    control();
    shareCamera();
  };
  return Object.assign(session, {
    play: thenShareCamera(play),
    pause: thenShareCamera(pause),
    stop: thenShareCamera(stop),
    goLive: thenShareCamera(goLive),
    dispose() {
      dispose();
      backdrop?.dispose();
    },
  });
}

/**
 * Resolve a Babylon asset loader from the host page and load {@link
 * ReplayInSceneOptions.backdropUrl} into the scene. Prefers an explicit
 * `loadBackdrop`, then a global `BABYLON.LoadAssetContainerAsync` (Babylon 7+) or
 * `BABYLON.SceneLoader.LoadAssetContainerAsync` (legacy). Logs a warning and skips
 * (without throwing) when no loader is available — replay still runs.
 */
async function loadBackdropFromHost(
  options: ReplayInSceneOptions,
  log: (...args: unknown[]) => void,
): Promise<SceneBackdrop | undefined> {
  const source = options.backdropUrl;
  if (source === undefined) return undefined;
  const loader = resolveHostBackdropLoader(options);
  if (!loader) {
    console.warn(
      `${LOG_PREFIX} a backdrop was requested but no Babylon loader was found. ` +
        `Pass \`loadBackdrop\`, or expose Babylon as \`window.BABYLON\` with ` +
        `\`LoadAssetContainerAsync\` (and a glTF loader registered). Replaying without a backdrop.`,
    );
    return undefined;
  }
  const label = typeof source === "string" ? source : (source.name ?? "dropped file");
  log(`loading backdrop "${label}"`);
  try {
    const backdrop = await loadSceneBackdropWith(
      (pluginExtension) => loader(source, options.scene, pluginExtension),
      { pluginExtension: options.backdropPluginExtension },
    );
    log(`backdrop loaded (${backdrop.meshes.length} meshes)`);
    return backdrop;
  } catch (err) {
    console.warn(`${LOG_PREFIX} failed to load backdrop "${label}":`, err);
    return undefined;
  }
}

/** Minimal structural view of the host page's Babylon namespace. */
interface HostBabylon {
  LoadAssetContainerAsync?: (
    source: string | File,
    scene: Scene,
    options?: { pluginExtension?: string },
  ) => Promise<BackdropAssetContainer>;
  SceneLoader?: {
    LoadAssetContainerAsync?: (
      rootUrl: string | File,
      sceneFilename: string,
      scene: Scene,
      onProgress?: null,
      pluginExtension?: string,
    ) => Promise<BackdropAssetContainer>;
  };
}

/** Build a `(source, scene, pluginExtension) => Promise<AssetContainer>` loader. */
function resolveHostBackdropLoader(
  options: ReplayInSceneOptions,
):
  | ((
      source: string | File,
      scene: Scene,
      pluginExtension: string | undefined,
    ) => Promise<BackdropAssetContainer>)
  | null {
  if (options.loadBackdrop) return options.loadBackdrop;
  const babylon = (globalThis as { BABYLON?: HostBabylon }).BABYLON;
  if (babylon?.LoadAssetContainerAsync) {
    const load = babylon.LoadAssetContainerAsync.bind(babylon);
    return (source, scene, pluginExtension) =>
      load(source, scene, pluginExtension ? { pluginExtension } : undefined);
  }
  const legacy = babylon?.SceneLoader?.LoadAssetContainerAsync;
  if (legacy) {
    const load = legacy.bind(babylon.SceneLoader);
    return (source, scene, pluginExtension) => load(source, "", scene, null, pluginExtension);
  }
  return null;
}

export { createBabylonReplayDriver, fetchSessionEvents, fetchSessionEventsStream, ReplayPlayer };
export type { BabylonReplayDriverOptions, ReplayHandle };
