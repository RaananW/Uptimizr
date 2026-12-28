import { SCHEMA_VERSION, DEFAULT_SCENE_ID, LIMITS, sceneIdSchema } from "@uptimizr/schema";
import type { AnyEvent, CollectRequest, CustomPropValue, Vec3 } from "@uptimizr/schema";

import { EventQueue, type TakenEvents } from "./queue.js";
import { randomId } from "./idgen.js";
import { createBeaconTransport } from "./transport.js";
import {
  createMainProcessor,
  createWorkerProcessor,
  type Processor,
  type WorkerFactory,
} from "./processor.js";
import { createAggregator, type AggregatorConfig } from "./aggregation/aggregator.js";
import type { Snapshot } from "./aggregation/snapshot.js";
import {
  createMainSink,
  createWorkerAggregationSink,
  type AggregationSink,
} from "./aggregationSink.js";
import { SDK_VERSION } from "./version.js";
import type {
  CapabilityChangeReport,
  Collector,
  CollectorContext,
  CollectorHandle,
  EventInput,
  ResolvedConfig,
  StartMeta,
  TrackInputOptions,
  Transport,
  UptimizrConfig,
} from "./types.js";

const DEFAULTS = {
  batchSize: 20,
  flushIntervalMs: 5000,
  maxQueueSize: 1000,
  resizeDebounceMs: 250,
} as const;

/**
 * Largest serialized batch body, in UTF-8 bytes. It stays under the browser's
 * keepalive quota (64 KiB in Chromium, shared by the requests and beacons in flight)
 * (#402): the page-exit flush is beacon-only, and `navigator.sendBeacon` refuses a
 * body over the quota. A `fetch` under it can outlive the page (ADR 0064).
 */
const MAX_BATCH_BYTES = 60_000;
/** Delay before the first retry of a failed flush; it doubles per consecutive failure. */
const RETRY_BASE_MS = 1000;
/** Longest delay between retries of a failed flush, before {@link jittered}. */
const RETRY_MAX_MS = 60_000;
/**
 * Shortest gap between two flushes started by the batch-size trigger. One flush
 * a second, each sending up to `MAX_BATCH_BYTES` per request, keeps even a busy
 * scene well under the collector's default ingest limit (300 requests a minute).
 */
const MIN_BATCH_FLUSH_GAP_MS = 1000;
/** Longest `stop()` waits for a batch the offload worker is still sending. */
const STOP_WAIT_MS = 3000;

/**
 * A random delay between half of `ms` and all of it, so that browsers that failed
 * together, when the collector went away, do not come back together.
 */
function jittered(ms: number): number {
  return ms * (0.5 + Math.random() / 2);
}

/** Whether `work` settled, either way, within `ms`. */
async function settlesWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      // One more task: after a long block of the main thread, answers that came in
      // time are still waiting behind this timer.
      timer = setTimeout(() => resolve(false), 0);
    }, ms);
  });
  const settled = work.then(
    () => true,
    () => true,
  );
  const result = await Promise.race([settled, timeout]);
  clearTimeout(timer);
  return result;
}

function resolveConfig(config: UptimizrConfig): ResolvedConfig {
  return {
    projectId: config.projectId,
    endpoint: config.endpoint,
    sdkVersion: config.sdkVersion ?? SDK_VERSION,
    batchSize: config.batchSize ?? DEFAULTS.batchSize,
    flushIntervalMs: config.flushIntervalMs ?? DEFAULTS.flushIntervalMs,
    maxQueueSize: config.maxQueueSize ?? DEFAULTS.maxQueueSize,
    offload: config.offload ?? "main",
    disabled: config.disabled ?? false,
    captureLifecycle: config.captureLifecycle ?? true,
    resizeDebounceMs: config.resizeDebounceMs ?? DEFAULTS.resizeDebounceMs,
    captureErrors: config.captureErrors ?? false,
    captureGraphicsDiagnostics: config.captureGraphicsDiagnostics ?? false,
    captureShaderSource: config.captureShaderSource ?? false,
    debug: config.debug ?? false,
  };
}

/** The collect request for a run of queued events. */
function toRequest({ events, batchId }: TakenEvents): CollectRequest {
  return { schemaVersion: SCHEMA_VERSION, events, ...(batchId ? { meta: { batchId } } : {}) };
}

/** One steady-state flush, however many `flush()` calls joined it. */
interface FlushRun {
  /** Set by each `flush()` call; the run does another round while it is set. */
  requested: boolean;
  done: Promise<void>;
  /** Where its current batch went. */
  processor?: Processor;
}

/** What every event of a run is stamped with. */
interface RunStamp {
  scene: string;
  url?: string;
  pageMeta?: AnyEvent["pageMeta"];
}

/** A collector that is running, with the handle that tears it down. */
interface RunningCollector {
  readonly collector: Collector;
  readonly handle: CollectorHandle;
  /** Cut the collector's context off, so a late callback of a stopped run emits nothing. */
  detach(): void;
}

/**
 * The core Uptimizr client. Framework-agnostic: it owns the session, the event
 * queue, batching/flush scheduling, and transport. Engine-specific capture is added
 * via `use(collector)` (e.g. the Babylon adapter), keeping this package free of any
 * 3D-engine dependency.
 *
 * Privacy: no cookies, no persistent client ID. The `sessionId` is in-memory only
 * and the server assigns the cookieless `visitorId` during ingestion (ADR 0003).
 */
export class UptimizrClient {
  readonly config: ResolvedConfig;
  readonly sessionId: string;

  private readonly queue: EventQueue;
  private readonly transport: Transport;
  private processor: Processor;
  private readonly beforeSend?: (event: AnyEvent) => AnyEvent | null;
  private readonly collectors: Collector[] = [];
  private readonly running: RunningCollector[] = [];
  private readonly aggSinks = new Set<AggregationSink>();
  /** The sinks that have a worker, so that {@link stop} may have to wait for them. */
  private readonly workerSinks = new WeakSet<AggregationSink>();
  /** Sinks closed by {@link pause} that may still owe events captured before it. */
  private readonly drainingSinks = new Set<AggregationSink>();
  /** Set when a custom transport disables worker offload (main-thread closure). */
  private readonly customTransport?: Transport;
  /** Bundler escape hatch for constructing the offload worker. */
  private readonly createWorkerFn?: () => Worker;

  private started = false;
  private paused = false;
  /** What {@link resume} has to do, mainly starting the collectors again. */
  private readonly resumers: Array<() => void> = [];
  /** The scene set while paused; it takes over when capture does. */
  private pendingScene: string | undefined;
  private startedAt = 0;
  /**
   * {@link stop} replaces it with a copy. The workers it still waits for keep the old
   * one, so a `start()` made meanwhile does not move their events to its scene or page.
   */
  private stamp: RunStamp = { scene: DEFAULT_SCENE_ID };
  private flushTimer: ReturnType<typeof setInterval> | undefined;
  /**
   * The running steady-state flush, if any. At most one runs at a time, except that
   * {@link stop} lets go of it: it then ends after the batch it is sending.
   */
  private flushRun: FlushRun | undefined;
  /** Resolves when the last {@link stop} is done; unset while none is running. */
  private stopping: Promise<void> | undefined;
  /** Consecutive failed steady-state sends; sets the backoff delay. */
  private failedSends = 0;
  /** Pending backoff retry. While it is set, the batch-size and interval triggers hold off. */
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the batch-size trigger last started a flush (see {@link flushForBatchSize}). */
  private lastBatchFlushAt = -Infinity;
  /** A batch-size flush waiting out {@link MIN_BATCH_FLUSH_GAP_MS}. */
  private batchFlushTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Byte cap for a steady-state batch. Sizing serializes on the main thread, which
   * is what offload exists to avoid (ADR 0031), so the worker processor lifts the
   * cap. The worker applies its own, larger one after serializing (#417).
   */
  private steadyStateMaxBytes = MAX_BATCH_BYTES;
  /** Set when an offload worker failed: the client does not try another. */
  private workerFailed = false;
  /** The processor in use, when it is a worker. */
  private workerProcessor: Processor | undefined;
  /** Set when {@link stop} has let go of the worker: {@link start} opens a new one. */
  private workerReleased = false;
  private resizeTimer: ReturnType<typeof setTimeout> | undefined;
  /** The last `viewport_resize` sent, so {@link resume} can tell whether it is stale. */
  private lastViewport: string | undefined;
  private errorCount = 0;
  private lastErrorKey: string | undefined;
  /**
   * Best-effort camera-position source (issue #154). A connector registers this
   * via {@link CollectorContext.setPositionProvider}; the client queries it when
   * emitting a spatially-meaningful diagnostic (`runtime_error` /
   * `graphics_diagnostic`) that didn't already carry a `position`, so those events
   * gain a world location for the spatial error heatmap. Returns `undefined` when
   * no camera can be resolved; a throwing provider is swallowed (never breaks emit).
   */
  private positionProvider?: () => Vec3 | undefined;
  private readonly boundVisibility = () => this.onVisibilityChange();
  private readonly boundPageHide = () => {
    void this.stop("hidden");
  };
  private readonly boundFocus = () => this.onFocusChange(true);
  private readonly boundBlur = () => this.onFocusChange(false);
  private readonly boundResize = () => this.onResize();
  private readonly boundError = (event: ErrorEvent) => this.onErrorEvent(event);
  private readonly boundRejection = (event: PromiseRejectionEvent) =>
    this.onUnhandledRejection(event);

  constructor(config: UptimizrConfig) {
    this.config = resolveConfig(config);
    this.sessionId = randomId();
    this.queue = new EventQueue(this.config.maxQueueSize);
    this.transport = config.transport ?? createBeaconTransport(this.config.endpoint, this.config);
    this.customTransport = config.transport;
    this.createWorkerFn = config.createWorker;
    this.processor = this.createProcessor();
    this.beforeSend = config.beforeSend;
  }

  /** Register a capture plugin. Call before `start` (or after; it starts immediately). */
  use(collector: Collector): this {
    this.collectors.push(collector);
    if (this.started) {
      this.launchCollector(collector);
    }
    return this;
  }

  /** Begin the session: emit `session_start`, schedule flushing, and start collectors. */
  start(meta: StartMeta = {}): void {
    if (this.started || this.config.disabled) {
      return;
    }
    this.started = true;
    if (this.workerReleased) {
      this.workerReleased = false;
      this.processor = this.createProcessor();
    }
    this.startedAt = this.now();
    this.stamp.url = meta.url ?? this.defaultUrl();
    this.stamp.pageMeta = meta.pageMeta;

    // Apply the initial scene (if any) before session_start so it is stamped.
    if (meta.sceneId != null) {
      const parsed = sceneIdSchema.safeParse(meta.sceneId);
      if (parsed.success) {
        this.stamp.scene = parsed.data;
      } else {
        this.log(`ignoring invalid initial sceneId: ${String(meta.sceneId)}`);
      }
    }

    // The session boundaries are sent even while paused: without them the rest of
    // the session has no device, connector or end.
    this.emitInternal(
      {
        type: "session_start",
        ...(meta.device ? { device: meta.device } : {}),
        ...(meta.graphics ? { graphics: meta.graphics } : {}),
        ...(meta.scene ? { scene: meta.scene } : {}),
        ...(meta.connector ? { connector: meta.connector } : {}),
        ...(meta.user ? { user: meta.user } : {}),
      },
      this.startedAt,
    );

    if (this.config.flushIntervalMs > 0) {
      this.flushTimer = setInterval(() => this.autoFlush(), this.config.flushIntervalMs);
    }
    this.bindLifecycle();

    for (const collector of this.collectors) {
      this.launchCollector(collector);
    }
  }

  /** Whether capture is paused (see {@link pause}). */
  get isPaused(): boolean {
    return this.paused;
  }

  /**
   * Stop capturing without ending the session, for example while the app drives
   * the camera itself. What is already queued is sent. Until {@link resume},
   * nothing is recorded, `track()` and errors included, and nothing is kept to
   * send later. Open measurements (a hover, a visibility window, a drag) are
   * dropped, because finishing them later would count the paused time.
   *
   * Collectors are stopped here and started again by `resume()`, which is what
   * gives them all a clean slate. One that has to stay alive implements
   * {@link CollectorHandle.pause}.
   *
   * `session_start` and `session_end` are still sent. Calling this twice, or on a
   * disabled client, does nothing. It may be called before `start()`.
   */
  pause(): void {
    if (this.paused || this.config.disabled) {
      return;
    }
    // First, so the trailing events collectors emit from `stop()` are dropped too.
    this.paused = true;
    if (!this.started) {
      return;
    }
    if (this.config.captureLifecycle) {
      this.clearResizeTimer(); // `resume()` compares the size itself
      this.resumers.push(() => this.emitViewportResize(true));
    }
    for (const run of this.running.splice(0)) {
      this.pauseCollector(run);
    }
    // Snapshots already in a worker still come back as events. Close each sink once
    // they have; `createAggregation` opens a fresh one after the pause.
    for (const sink of this.aggSinks) {
      this.drainingSinks.add(sink);
      void sink.drain().then(() => {
        if (this.drainingSinks.delete(sink)) {
          sink.dispose();
        }
      });
    }
    this.aggSinks.clear();
    this.autoFlush();
  }

  /**
   * Capture again after {@link pause}. If the scene or the viewport changed in the
   * meantime, one `scene_change` or `viewport_resize` says so first. Does nothing
   * when the client is not paused.
   */
  resume(): void {
    if (!this.paused) {
      return;
    }
    this.paused = false;
    const scene = this.takePendingScene();
    if (scene !== undefined) {
      this.setScene(scene);
    }
    for (const run of this.resumers.splice(0)) {
      try {
        run();
      } catch (err) {
        this.log("a collector failed to resume", err);
      }
    }
  }

  /**
   * Switch the active scene/area (ADR 0010). Stamps the new `sceneId` on every
   * subsequent event and emits an ordered `scene_change` marker so the replay
   * timeline records the transition. Invalid ids are ignored (logged in debug).
   * No-ops if the scene is unchanged. May be called before `start`, in which case
   * the scene is applied to `session_start`. While paused, the last scene set wins
   * and its `scene_change` is emitted by {@link resume}.
   */
  setScene(sceneId: string): void {
    if (this.config.disabled) {
      return;
    }
    const parsed = sceneIdSchema.safeParse(sceneId);
    if (!parsed.success) {
      this.log(`ignoring invalid sceneId: ${String(sceneId)}`);
      return;
    }
    if (this.paused && this.started) {
      // Not stamped yet: a worker may still return events from before the pause.
      this.pendingScene = parsed.data;
      return;
    }
    if (parsed.data === this.stamp.scene) {
      return;
    }
    this.stamp.scene = parsed.data;
    if (this.started) {
      this.emit({ type: "scene_change" } as EventInput);
    }
  }

  /**
   * Register a best-effort camera-position source (issue #154). Connectors that
   * can introspect the live camera (e.g. `@uptimizr/babylon`) call this so the
   * client can stamp a world `position` on spatially-meaningful diagnostics
   * (`runtime_error` / `graphics_diagnostic`) that don't already carry one,
   * powering the spatial error heatmap. Pass `undefined` to clear it (e.g. on
   * connector teardown). Last registration wins.
   */
  setPositionProvider(provider: (() => Vec3 | undefined) | undefined): void {
    this.positionProvider = provider;
  }

  /** Build the envelope and queue an event. Dropped before `start`, while paused and when disabled. */
  emit(input: EventInput): void {
    if (!this.started || this.paused || this.config.disabled) {
      return;
    }
    this.emitInternal(input, this.now());
  }

  /**
   * Build the envelope (stamping the given `ts`) and queue an event. Unlike the
   * public {@link emit}, this does **not** gate on `started` or `paused`, so
   * finalized events returned asynchronously from the worker-resident aggregator are
   * still queued while the session is draining on stop (replay-completeness, ADR 0031
   * §5) and just after a pause. The `ts` is the snapshot's page-stamped capture time,
   * so worker round-trip latency does not skew timestamps.
   */
  private emitInternal(input: EventInput, ts: number, stamp = this.stamp): void {
    if (this.config.disabled) {
      return;
    }
    const event = {
      ...input,
      projectId: this.config.projectId,
      sessionId: this.sessionId,
      ts,
      sdkVersion: this.config.sdkVersion,
      ...(stamp.url ? { url: stamp.url } : {}),
      ...(stamp.scene !== DEFAULT_SCENE_ID ? { sceneId: stamp.scene } : {}),
      ...(stamp.pageMeta ? { pageMeta: stamp.pageMeta } : {}),
    } as AnyEvent;

    this.enrichPosition(event);

    const finalEvent = this.beforeSend ? this.beforeSend(event) : event;
    if (!finalEvent) {
      return;
    }

    this.queue.enqueue(finalEvent);
    // Not for what a worker still returns during `stop()`, which sends that itself.
    if (this.started && this.queue.size >= this.config.batchSize) {
      this.flushForBatchSize();
    }
  }

  /**
   * The batch-size trigger, paced to one flush per {@link MIN_BATCH_FLUSH_GAP_MS}.
   * Unpaced, a scene emitting faster than `batchSize` events per round trip
   * (an animated character's `node_transform` stream, say) sent a request per
   * round trip, ten a second on a fast network, past the collector's ingest
   * rate limit. Every refused batch then waited in a queue that overflowed. A
   * paced flush sends everything queued, in byte-bounded batches, so the
   * request rate follows the data volume instead of the event count.
   */
  private flushForBatchSize(): void {
    if (this.batchFlushTimer !== undefined) {
      return; // a paced flush is already due
    }
    const wait = this.lastBatchFlushAt + MIN_BATCH_FLUSH_GAP_MS - this.now();
    if (wait <= 0) {
      this.lastBatchFlushAt = this.now();
      this.autoFlush();
      return;
    }
    this.batchFlushTimer = setTimeout(() => {
      this.batchFlushTimer = undefined;
      this.lastBatchFlushAt = this.now();
      this.autoFlush();
    }, wait);
  }

  /**
   * A flush the client starts on its own (batch size reached, interval tick).
   * Held back while a failed flush waits out its backoff, so an outage costs one
   * attempt per backoff step instead of one per emitted event (#402).
   */
  private autoFlush(): void {
    if (this.retryTimer === undefined) {
      void this.flush();
    }
  }

  /**
   * Attach a best-effort camera `position` to a spatially-meaningful diagnostic
   * (issue #154). Only `runtime_error` / `graphics_diagnostic` are enriched, and
   * only when the event doesn't already carry a `position` and a
   * {@link positionProvider} is registered. Runs before `beforeSend` so deployers
   * can still redact/drop it. A missing (`undefined`) or throwing provider leaves
   * the event untouched — enrichment must never break emission.
   */
  private enrichPosition(event: AnyEvent): void {
    if (event.type !== "runtime_error" && event.type !== "graphics_diagnostic") {
      return;
    }
    if (this.positionProvider === undefined || (event as { position?: Vec3 }).position) {
      return;
    }
    try {
      const position = this.positionProvider();
      if (position) {
        (event as { position?: Vec3 }).position = position;
      }
    } catch (err) {
      this.log("positionProvider threw; emitting without position", err);
    }
  }

  /** Emit a developer-defined `custom` event. */
  track(name: string, props?: Record<string, CustomPropValue>): void {
    this.emit({ type: "custom", name, ...(props ? { props } : {}) } as EventInput);
  }

  /**
   * Emit an `input_action` for a discrete, non-pointer input — a keyboard
   * key/chord or a gamepad button bound to an app action (ADR 0023). This is the
   * engine-neutral path: the host app reports the *semantic* action it mapped the
   * input to. Pointer/ray inputs flow through the connector's `pointer_*` /
   * `mesh_interaction` capture instead; continuous navigation stays in
   * `camera_sample`.
   *
   * Privacy (ADR 0003): pass app-defined action labels only — never raw typed
   * text. `source` defaults to `"keyboard"` since that is the most common caller.
   */
  trackInput(action: string, opts: TrackInputOptions = {}): void {
    if (!action) {
      return;
    }
    this.emit({
      type: "input_action",
      action,
      source: opts.source ?? "keyboard",
      ...(opts.code ? { code: opts.code } : {}),
      ...(typeof opts.button === "number" ? { button: opts.button } : {}),
      ...(typeof opts.pressed === "boolean" ? { pressed: opts.pressed } : {}),
      ...(opts.handedness ? { handedness: opts.handedness } : {}),
      ...(opts.sourceId ? { sourceId: opts.sourceId } : {}),
    } as EventInput);
  }

  /**
   * Report a capability / fidelity transition — a fallback or recovery (#49,
   * design §E). Engines decide their backend at init and rarely expose a runtime
   * "I downgraded" hook, so this is the engine-neutral, **app-reported** path: the
   * host app describes the transition it performed (e.g. a WebGPU→WebGL2
   * downgrade, a quality/LOD auto-downgrade, or a re-init after a lost device).
   * This pairs with the raw `context_lost` / `context_restored` lifecycle events.
   *
   * Privacy (ADR 0003): pass low-cardinality, app-defined tokens only — never raw
   * device strings or PII.
   */
  reportCapabilityChange(change: CapabilityChangeReport): void {
    if (!change.kind) {
      return;
    }
    this.emit({
      type: "capability_change",
      kind: change.kind,
      ...(change.from ? { from: change.from } : {}),
      ...(change.to ? { to: change.to } : {}),
      ...(change.reason ? { reason: change.reason } : {}),
      ...(typeof change.durationMs === "number" ? { durationMs: change.durationMs } : {}),
      ...(change.source ? { source: change.source } : {}),
      ...(change.handedness ? { handedness: change.handedness } : {}),
    } as EventInput);
  }

  /**
   * Send the queued events, split into batches of at most `LIMITS.maxBatchEvents`
   * events and (except on the worker path) at most `MAX_BATCH_BYTES` serialized,
   * so a request can outlive the page. Each carries a batch ID (ADR 0064).
   *
   * Single-flight: a call made while a flush is running joins it, and if that
   * flush succeeds one more round sends what was queued in the meantime. Batches
   * go one at a time, in order; the first failure re-queues that batch (everything
   * after it stays queued) and schedules a retry on an exponential backoff (1s,
   * doubling, capped at 60s, less a random part of up to half). A direct call attempts
   * at once, backoff or not; the batch-size and interval triggers wait the backoff out.
   *
   * `unload: true` is the page-exit path: it never waits on a running flush or a
   * backoff (see {@link flushUnload}).
   */
  flush(opts?: { unload?: boolean }): Promise<void> {
    if (opts?.unload) {
      return this.flushUnload();
    }
    if (this.flushRun) {
      this.flushRun.requested = true;
      return this.flushRun.done;
    }
    const run: FlushRun = { requested: true, done: Promise.resolve() };
    this.flushRun = run;
    run.done = this.runFlushRounds(run);
    return run.done;
  }

  /** Drive {@link flush} rounds until no further round was requested or one fails. */
  private async runFlushRounds(run: FlushRun): Promise<void> {
    try {
      while (run.requested) {
        run.requested = false;
        if (!(await this.sendQueued(run))) {
          return;
        }
      }
    } finally {
      if (this.flushRun === run) {
        this.flushRun = undefined;
      }
    }
  }

  /**
   * Send what is queued when the round starts, one bounded batch at a time.
   * Steady-state batches may be offloaded to a worker (ADR 0031). Resolves
   * `false` after the first failed batch, which is re-queued in order, or once
   * {@link stop} has let go of the run.
   */
  private async sendQueued(run: FlushRun): Promise<boolean> {
    let remaining = this.queue.size;
    while (remaining > 0 && this.queue.size > 0) {
      const taken = this.queue.take(
        Math.min(remaining, LIMITS.maxBatchEvents),
        this.steadyStateMaxBytes,
      );
      remaining -= taken.events.length;
      let handled = 0;
      run.processor = this.processor;
      const ok = await run.processor.process(toRequest(taken), (count) => {
        handled = count;
      });
      if (!ok) {
        // The worker posts an oversized batch in parts (#417): what it already
        // settled must not be sent again, and it counts as progress for the backoff.
        const rest: TakenEvents = {
          events: taken.events.slice(handled),
          entries: taken.entries.slice(handled),
        };
        this.queue.requeue(rest);
        this.log("flush failed; re-queued", rest.events.length);
        if (this.flushRun === run) {
          if (handled > 0) this.endBackoff();
          this.scheduleRetry();
        }
        return false;
      }
      if (this.flushRun !== run) {
        return false; // the backoff and the rest of the queue belong to a later run
      }
      this.endBackoff();
    }
    return true;
  }

  /**
   * The page-exit flush (`visibilitychange: hidden`, `stop()`). It hands every
   * batch to the main-thread unload path in the current task, without awaiting
   * one before the next, because the page may be gone once the handler returns
   * (ADR 0006, ADR 0031 §5). It ignores the backoff and does not wait for a
   * running steady-state flush. Batches stay under `MAX_BATCH_BYTES` so each one
   * fits the beacon quota; the ones the browser refuses are re-queued in order.
   */
  private async flushUnload(): Promise<void> {
    const sends: Array<{ taken: TakenEvents; result: Promise<boolean> }> = [];
    let remaining = this.queue.size;
    while (remaining > 0 && this.queue.size > 0) {
      const taken = this.queue.take(Math.min(remaining, LIMITS.maxBatchEvents), MAX_BATCH_BYTES);
      remaining -= taken.events.length;
      let result: Promise<boolean>;
      try {
        result = this.processor.processUnload(toRequest(taken));
      } catch (err) {
        result = Promise.reject(err);
      }
      sends.push({ taken, result });
    }
    const outcomes = await Promise.allSettled(sends.map((send) => send.result));
    let rejection: PromiseRejectedResult | undefined;
    outcomes.forEach((outcome, i) => {
      if (outcome.status === "rejected") {
        rejection ??= outcome;
      } else if (!outcome.value) {
        const { taken } = sends[i]!;
        this.queue.requeue(taken);
        this.log("unload flush refused; re-queued", taken.events.length);
      }
    });
    if (rejection) {
      throw rejection.reason;
    }
  }

  /** After a failed steady-state send, schedule the next attempt on the backoff. */
  private scheduleRetry(): void {
    this.failedSends += 1;
    this.clearRetryTimer();
    if (!this.started) {
      return; // stopped: the unload flush was the last attempt
    }
    const delay = jittered(Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (this.failedSends - 1)));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.flush();
    }, delay);
  }

  /** A batch got through: reset the backoff and cancel a pending retry. */
  private endBackoff(): void {
    this.failedSends = 0;
    this.clearRetryTimer();
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
  }

  /**
   * End the session, paused or not: emit `session_end`, flush, and tear down
   * collectors/timers. With worker offload it waits up to {@link STOP_WAIT_MS} for what
   * the workers still have; a call made meanwhile waits for the same. `start()` may be
   * called at any time after it.
   */
  stop(reason: "manual" | "hidden" | "unload" | "timeout" = "manual"): Promise<void> {
    if (!this.started) {
      return this.stopping ?? Promise.resolve();
    }
    const earlier = this.stopping;
    const ended = this.endSession(reason);
    const stopping = (earlier ? Promise.all([earlier, ended]).then(() => {}) : ended).finally(
      () => {
        if (this.stopping === stopping) {
          this.stopping = undefined;
        }
      },
    );
    this.stopping = stopping;
    return stopping;
  }

  private async endSession(reason: "manual" | "hidden" | "unload" | "timeout"): Promise<void> {
    this.resumers.length = 0; // a `resume()` from here on must not capture again
    this.stamp.scene = this.takePendingScene() ?? this.stamp.scene;
    const now = this.now();
    this.emitInternal(
      { type: "session_end", durationMs: now - this.startedAt, reason } as EventInput,
      now,
    );

    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = undefined;
    }
    if (this.batchFlushTimer !== undefined) {
      clearTimeout(this.batchFlushTimer);
      this.batchFlushTimer = undefined;
    }
    this.unbindLifecycle();
    for (const { handle } of this.running.splice(0)) {
      handle.stop();
    }
    // Everything up to the first `await` runs in the caller's task, so a `start()` made
    // right after `stop()` finds a stopped client, with nothing of this run left in it.
    this.started = false;
    this.paused = false;
    this.stamp = { ...this.stamp };
    this.clearRetryTimer();
    const worker = this.workerProcessor;
    if (worker) {
      this.useMainProcessor();
      this.workerReleased = true;
    }
    // A request on the main thread is not waited for: it outlives the page, and it may take
    // as long as its time limit. If it fails after all, its batch gets a last attempt then.
    const { flushRun } = this;
    const sending = worker && flushRun?.processor === worker ? flushRun.done : undefined;
    this.flushRun = undefined;
    if (flushRun && !sending) {
      void flushRun.done
        .then(() => (this.started ? undefined : this.flush({ unload: true })))
        .catch((err) => this.log("last attempt failed", err));
    }
    const sinks = [...this.aggSinks, ...this.drainingSinks];
    this.aggSinks.clear();
    this.drainingSinks.clear();

    // What the workers still owe: the events of the last aggregation windows (ADR 0031 §5;
    // `postMessage` ordering puts them before the answer to `drain()`), and the outcome of
    // a batch being sent, which terminating the worker would cut off. All of it shares one
    // deadline, because a worker that hangs never answers.
    const owed = sinks.filter((sink) => this.workerSinks.has(sink)).map((sink) => sink.drain());
    if (sending) {
      owed.push(sending);
    }
    const settled = owed.length > 0 && settlesWithin(Promise.allSettled(owed), STOP_WAIT_MS);
    try {
      // First, on the main thread (beacon-reliable, ADR 0031), in case the page is closing.
      await this.flush({ unload: true });
      await settled;
    } finally {
      for (const sink of sinks) {
        sink.dispose();
      }
      worker?.dispose();
    }
    if (owed.length > 0) {
      await sending; // settled by now: `dispose()` ended what was in flight
      if (!this.started) {
        await this.flush({ unload: true });
      }
    }
  }

  /** Current time in epoch ms. Isolated for test overrides. */
  now(): number {
    return Date.now();
  }

  /**
   * Choose the processor (ADR 0031). Defaults to the main-thread processor.
   * `offload: "worker"` opts into a worker for steady-state serialization +
   * dispatch, but only when no custom transport is set (a custom transport is a
   * main-thread closure the worker cannot run) and a worker can actually be
   * constructed; otherwise it transparently falls back to the main thread.
   */
  private createProcessor(): Processor {
    if (this.config.offload === "worker" && !this.workerFailed) {
      if (this.customTransport) {
        this.log("custom transport set; worker offload disabled (transport runs on main thread)");
      } else {
        const worker: Processor | null = createWorkerProcessor({
          endpoint: this.config.endpoint,
          debug: this.config.debug,
          unloadTransport: this.transport,
          onFailure: () => {
            this.workerFailed = true;
            this.log("offload worker failed; delivering on the main thread");
            // Not if `stop()` let go of it: a restarted client has a processor of its own.
            if (this.workerProcessor === worker) {
              this.useMainProcessor();
            }
          },
          ...(this.createWorkerFn
            ? { workerFactory: this.createWorkerFn as unknown as WorkerFactory }
            : {}),
        });
        if (worker) {
          this.steadyStateMaxBytes = Infinity;
          this.workerProcessor = worker;
          return worker;
        }
        this.log("worker offload unavailable; falling back to main-thread processor");
      }
    }
    return createMainProcessor(this.transport);
  }

  private useMainProcessor(): void {
    this.workerProcessor = undefined;
    this.steadyStateMaxBytes = MAX_BATCH_BYTES;
    this.processor = createMainProcessor(this.transport);
  }

  /**
   * Build the aggregation sink for a connector channel (ADR 0031 follow-up, #10),
   * mirroring {@link createProcessor}. With `offload: "worker"` (and no custom
   * transport) snapshots are aggregated in a worker; otherwise — or if a worker
   * cannot be constructed — a synchronous main-thread aggregator runs, keeping the
   * default path byte-for-byte identical to inline-connector aggregation.
   *
   * {@link pause} closes the sink, and with it any open window; the first snapshot
   * after it opens a new one.
   */
  private createAggregation(config: AggregatorConfig): (snapshot: Snapshot) => void {
    let sink = this.openAggregationSink(config);
    return (snapshot) => {
      if (!this.started || this.paused) {
        return;
      }
      if (!this.aggSinks.has(sink)) {
        sink = this.openAggregationSink(config);
      }
      sink.ingest(snapshot, this.now(), this.stamp.scene);
    };
  }

  private openAggregationSink(config: AggregatorConfig): AggregationSink {
    if (this.config.offload === "worker" && !this.customTransport && !this.workerFailed) {
      const { stamp } = this;
      const sink = createWorkerAggregationSink({
        config,
        onEvents: (events, capturedAt, scene = stamp.scene) => {
          for (const event of events) {
            this.emitInternal(event, capturedAt, { ...stamp, scene });
          }
        },
        onFailure: () => {
          this.workerFailed = true;
          this.log("offload worker failed; aggregating on the main thread");
        },
        ...(this.createWorkerFn
          ? { workerFactory: this.createWorkerFn as unknown as WorkerFactory }
          : {}),
      });
      if (sink) {
        this.workerSinks.add(sink);
        this.aggSinks.add(sink);
        return sink;
      }
      this.log("worker aggregation unavailable; falling back to main-thread aggregator");
    }
    const aggregator = createAggregator({ ...config, emit: (event) => this.emit(event) });
    const sink = createMainSink(aggregator);
    this.aggSinks.add(sink);
    return sink;
  }

  /** Start a collector now, or on {@link resume} while paused. */
  private launchCollector(collector: Collector): void {
    if (this.paused) {
      this.resumers.push(() => this.startCollector(collector));
    } else {
      this.startCollector(collector);
    }
  }

  private startCollector(collector: Collector, resumed = false): void {
    let live = true;
    const whileLive =
      <A extends unknown[]>(fn: (...args: A) => void) =>
      (...args: A): void => {
        if (live) fn(...args);
      };
    const ctx: CollectorContext = {
      config: this.config,
      sessionId: this.sessionId,
      resumed,
      emit: whileLive((event) => this.emit(event)),
      track: whileLive((name, props) => this.track(name, props)),
      trackInput: whileLive((action, opts) => this.trackInput(action, opts)),
      reportCapabilityChange: whileLive((change) => this.reportCapabilityChange(change)),
      setScene: whileLive((sceneId) => this.setScene(sceneId)),
      setPositionProvider: whileLive((provider) => this.setPositionProvider(provider)),
      createAggregation: (config) => whileLive(this.createAggregation(config)),
      now: () => this.now(),
    };
    try {
      const handle = collector.start(ctx);
      // Without a handle there is nothing to stop: the collector runs on, and what it
      // emits while paused is dropped by `emit`.
      if (handle) {
        this.running.push({
          collector,
          handle,
          detach: () => {
            live = false;
          },
        });
      }
    } catch (err) {
      this.log(`collector "${collector.name}" failed to start`, err);
    }
  }

  /** Pause one collector: through its own hook, or by stopping it to start it afresh. */
  private pauseCollector(run: RunningCollector): void {
    const { collector, handle } = run;
    try {
      if (handle.pause) {
        this.running.push(run);
        this.resumers.push(handle.pause());
        return;
      }
      this.resumers.push(() => this.startCollector(collector, true));
      handle.stop();
    } catch (err) {
      this.log(`collector "${collector.name}" failed to pause`, err);
    }
    run.detach();
  }

  private takePendingScene(): string | undefined {
    const scene = this.pendingScene;
    this.pendingScene = undefined;
    return scene;
  }

  private onVisibilityChange(): void {
    const doc = (globalThis as { document?: Document }).document;
    const hidden = doc?.visibilityState === "hidden";
    if (this.config.captureLifecycle && doc) {
      this.emit({ type: "visibility_change", state: hidden ? "hidden" : "visible" } as EventInput);
    }
    if (hidden) {
      void this.flush({ unload: true });
    }
  }

  private onFocusChange(focused: boolean): void {
    if (this.config.captureLifecycle) {
      this.emit({ type: "focus_change", focused } as EventInput);
    }
  }

  private onResize(): void {
    if (!this.config.captureLifecycle || this.paused) {
      return;
    }
    this.clearResizeTimer();
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = undefined;
      this.emitViewportResize();
    }, this.config.resizeDebounceMs);
  }

  private clearResizeTimer(): void {
    if (this.resizeTimer) {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = undefined;
    }
  }

  /**
   * Emit a `viewport_resize` from the current window dimensions, if available. With
   * `onlyIfChanged`, skip it when the last one sent already says the same.
   */
  private emitViewportResize(onlyIfChanged = false): void {
    const g = globalThis as {
      innerWidth?: number;
      innerHeight?: number;
      devicePixelRatio?: number;
    };
    if (typeof g.innerWidth !== "number" || typeof g.innerHeight !== "number") {
      return;
    }
    if (g.innerWidth <= 0 || g.innerHeight <= 0) {
      return;
    }
    const viewport = `${g.innerWidth}x${g.innerHeight}@${g.devicePixelRatio}`;
    if (onlyIfChanged && viewport === this.lastViewport) {
      return;
    }
    this.lastViewport = viewport;
    this.emit({
      type: "viewport_resize",
      width: g.innerWidth,
      height: g.innerHeight,
      ...(typeof g.devicePixelRatio === "number" ? { dpr: g.devicePixelRatio } : {}),
    } as EventInput);
  }

  /** Max `runtime_error` events emitted per session (ADR 0013 storm control). */
  private static readonly MAX_ERRORS_PER_SESSION = 50;

  private onErrorEvent(event: ErrorEvent): void {
    this.emitError({
      kind: "error",
      message: event.message || "Unknown error",
      ...(event.filename ? { source: event.filename } : {}),
      ...(typeof event.lineno === "number" ? { lineno: event.lineno } : {}),
      ...(typeof event.colno === "number" ? { colno: event.colno } : {}),
      ...(event.error instanceof Error && event.error.stack ? { stack: event.error.stack } : {}),
    });
  }

  private onUnhandledRejection(event: PromiseRejectionEvent): void {
    const reason = event.reason;
    const message =
      reason instanceof Error
        ? reason.message
        : typeof reason === "string"
          ? reason
          : "Unhandled promise rejection";
    this.emitError({
      kind: "unhandledrejection",
      message: message || "Unhandled promise rejection",
      ...(reason instanceof Error && reason.stack ? { stack: reason.stack } : {}),
    });
  }

  /**
   * Emit a `runtime_error`, applying ADR 0013 storm control: drop a consecutive
   * duplicate (same message+stack) and cap the total per session. Free-text
   * fields are length-bounded to match the schema; deeper redaction is the
   * deployer's job via `beforeSend`.
   */
  private emitError(input: {
    kind: "error" | "unhandledrejection";
    message: string;
    source?: string;
    lineno?: number;
    colno?: number;
    stack?: string;
  }): void {
    // Checked here, not only in `emit`: an error dropped by a pause must not use up the
    // cap, or suppress the same error after `resume()` as a duplicate.
    if (this.paused || this.errorCount >= UptimizrClient.MAX_ERRORS_PER_SESSION) return;
    const key = `${input.message}\u0000${input.stack ?? ""}`;
    if (key === this.lastErrorKey) return;
    this.lastErrorKey = key;
    this.errorCount += 1;
    this.emit({
      type: "runtime_error",
      kind: input.kind,
      message: input.message.slice(0, 1024),
      ...(input.source ? { source: input.source.slice(0, 1024) } : {}),
      ...(typeof input.lineno === "number" ? { lineno: input.lineno } : {}),
      ...(typeof input.colno === "number" ? { colno: input.colno } : {}),
      ...(input.stack ? { stack: input.stack.slice(0, 4096) } : {}),
    } as EventInput);
  }

  private bindLifecycle(): void {
    const doc = (globalThis as { document?: Document }).document;
    const win = (globalThis as { addEventListener?: Window["addEventListener"] }).addEventListener
      ? (globalThis as unknown as Window)
      : undefined;
    doc?.addEventListener("visibilitychange", this.boundVisibility);
    win?.addEventListener("pagehide", this.boundPageHide);
    if (this.config.captureLifecycle && win) {
      win.addEventListener("focus", this.boundFocus);
      win.addEventListener("blur", this.boundBlur);
      win.addEventListener("resize", this.boundResize);
      // Emit an initial viewport sample so every session has a known starting
      // viewport for heatmap normalization.
      if (this.paused) {
        this.resumers.push(() => this.emitViewportResize());
      } else {
        this.emitViewportResize();
      }
    }
    if (this.config.captureErrors && win) {
      win.addEventListener("error", this.boundError);
      win.addEventListener("unhandledrejection", this.boundRejection);
    }
  }

  private unbindLifecycle(): void {
    const doc = (globalThis as { document?: Document }).document;
    const win = (globalThis as { removeEventListener?: Window["removeEventListener"] })
      .removeEventListener
      ? (globalThis as unknown as Window)
      : undefined;
    doc?.removeEventListener("visibilitychange", this.boundVisibility);
    win?.removeEventListener("pagehide", this.boundPageHide);
    win?.removeEventListener("focus", this.boundFocus);
    win?.removeEventListener("blur", this.boundBlur);
    win?.removeEventListener("resize", this.boundResize);
    win?.removeEventListener("error", this.boundError);
    win?.removeEventListener("unhandledrejection", this.boundRejection);
    this.clearResizeTimer();
  }

  private defaultUrl(): string | undefined {
    const loc = (globalThis as { location?: Location }).location;
    return loc?.href;
  }

  private log(...args: unknown[]): void {
    if (this.config.debug) {
      console.debug("[uptimizr]", ...args);
    }
  }
}
