import type { AnyEvent } from "@uptimizr/schema";
import { eventKey } from "./eventKey.js";
import type {
  PlayerEnv,
  ReplayController,
  ReplayDriver,
  ReplayEventMap,
  ReplayMode,
  ReplayOptions,
  ReplayTimeline,
} from "./types.js";

function defaultEnv(): PlayerEnv {
  const hasRaf = typeof requestAnimationFrame === "function";
  return {
    now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
    requestFrame: (cb) =>
      hasRaf ? requestAnimationFrame(cb) : (setTimeout(cb, 16) as unknown as number),
    cancelFrame: (id) => (hasRaf ? cancelAnimationFrame(id) : clearTimeout(id)),
  };
}

/** Default {@link ReplayOptions.liveDelayMs}: just over the SDK's 5 s flush interval. */
const DEFAULT_LIVE_DELAY_MS = 6000;

/**
 * Drives an ordered session stream through a {@link ReplayDriver}, reconstructing
 * the session in the host's own scene.
 *
 * The core is the pure {@link update} method (apply everything up to a relative
 * elapsed time); {@link play} simply ticks it from an animation loop. Seeking
 * backward resets the driver and replays from the start — replay is deterministic.
 *
 * The same player follows a session that is still being recorded (ADR 0058): with
 * `live`, {@link append} grows the session and the playhead stays `liveDelayMs`
 * behind its newest event.
 */
export class ReplayPlayer implements ReplayController, ReplayTimeline {
  /** Sorted by `ts`. Everything before `cursor` has been applied, or came too late to be. */
  private readonly held: AnyEvent[] = [];
  private cursor = 0;
  /** Time zero: the first loaded event. Fixed from then on. */
  private baseTs = 0;
  /** `ts` at which a live session ends: its `session_end`, or the newest event at {@link end}. */
  private endTs = Infinity;
  /** How far the clock alone has grown the session (`liveDelayMs: 0`). */
  private grownMs = 0;

  private elapsed = 0;
  /** Changes whenever the playhead is moved, so a step can tell that a callback moved it again. */
  private moves = 0;
  private playing = false;
  private completed = false;
  private rafId: number | null = null;
  private lastWall = 0;

  private currentMode: ReplayMode;
  private growing: boolean;
  private reviewSpeed: number;
  private readonly liveDelayMs: number;
  private readonly listeners: { [K in keyof ReplayEventMap]: Set<ReplayEventMap[K]> } = {
    progress: new Set(),
    complete: new Set(),
    playing: new Set(),
    mode: new Set(),
    append: new Set(),
  };

  constructor(
    events: readonly AnyEvent[],
    private readonly driver: ReplayDriver,
    private readonly options: ReplayOptions = {},
    private readonly env: PlayerEnv = defaultEnv(),
  ) {
    this.growing = options.live ?? false;
    this.currentMode = this.growing ? "follow" : "review";
    this.reviewSpeed = options.speed ?? 1;
    this.liveDelayMs = Math.max(0, options.liveDelayMs ?? DEFAULT_LIVE_DELAY_MS);
    this.insert([...events].sort((a, b) => a.ts - b.ts));
    if (this.growing) this.elapsed = this.livePosition();
  }

  get events(): readonly AnyEvent[] {
    return this.held;
  }

  get startTs(): number {
    return this.baseTs;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get durationMs(): number {
    const newest = this.held[this.held.length - 1];
    return newest ? Math.max(this.rel(newest), this.grownMs) : 0;
  }

  get elapsedMs(): number {
    return this.elapsed;
  }

  get mode(): ReplayMode {
    return this.currentMode;
  }

  get speed(): number {
    return this.currentMode === "follow" ? 1 : this.reviewSpeed;
  }

  get canFollow(): boolean {
    return this.growing;
  }

  on<K extends keyof ReplayEventMap>(type: K, cb: ReplayEventMap[K]): () => void {
    this.listeners[type].add(cb);
    return () => {
      this.listeners[type].delete(cb);
    };
  }

  /** Apply all events up to `elapsedMs` (relative to the first event). */
  update(elapsedMs: number): void {
    this.moveTo(elapsedMs);
  }

  /**
   * The driver calls the host, and the host may use the controls. A call that moves the playhead
   * replaces this step. With `untilPaused`, `pause()` ends it at the event that called it; a seek
   * gets to its target, however many events on the way ask for a pause.
   */
  private moveTo(elapsedMs: number, untilPaused = false): void {
    let target = Math.min(Math.max(0, elapsedMs), this.durationMs);
    if (target < this.elapsed) this.rewind();
    const move = ++this.moves;
    this.elapsed = target; // a seek in a callback compares itself with it
    while (this.cursor < this.held.length && this.rel(this.held[this.cursor]!) <= target) {
      const event = this.held[this.cursor++]!;
      this.driver.apply(event);
      if (this.moves !== move) return;
      if (untilPaused && !this.playing) target = this.rel(event);
    }
    this.elapsed = target;

    if (this.growing && target >= this.endTs - this.baseTs) {
      this.growing = false;
      this.grownMs = 0; // the recorded end is known now
      this.elapsed = Math.min(target, this.durationMs);
      this.setMode("review");
    }

    this.options.onProgress?.(this.elapsed, this.durationMs);
    this.emit("progress", this.elapsed, this.durationMs);

    if (
      !this.completed &&
      !this.growing &&
      this.cursor >= this.held.length &&
      this.elapsed >= this.durationMs
    ) {
      this.completed = true;
      this.halt();
      this.options.onComplete?.();
      this.emit("complete");
    }
  }

  /** Move the playhead. Leaves follow mode; playback continues if it was running. */
  seek(elapsedMs: number): void {
    this.setMode("review");
    this.lastWall = this.env.now();
    this.update(elapsedMs);
  }

  /** Start playback. A live session without events yet starts with the first {@link append}. */
  play(): void {
    if (this.playing || (this.held.length === 0 && !this.growing)) return;
    if (this.completed) {
      this.rewind();
      this.update(0);
      if (this.completed) return; // nothing to play: every event is at time zero
    }
    this.playing = true;
    this.lastWall = this.env.now();
    this.schedule();
    this.emit("playing", true);
  }

  /** Stop the clock. Leaves follow mode. */
  pause(): void {
    this.halt();
    this.setMode("review");
  }

  stop(): void {
    this.pause();
    this.rewind();
  }

  setSpeed(speed: number): void {
    if (!Number.isFinite(speed) || speed <= 0) {
      throw new RangeError(`Replay speed must be a positive number, got ${speed}`);
    }
    if (this.playing) this.advance(); // time up to now passed at the old speed
    this.reviewSpeed = speed;
  }

  goLive(): void {
    if (!this.growing) return;
    this.play();
    if (!this.playing) return; // a callback paused it again
    this.setMode("follow");
    this.lastWall = this.env.now();
    // Never backward: a playhead already closer to the edge stays there.
    this.update(Math.max(this.elapsed, this.livePosition()));
  }

  end(): void {
    if (!this.growing) return;
    if (this.playing) this.advance();
    const newest = this.held[this.held.length - 1];
    this.endTs = Math.min(this.endTs, newest?.ts ?? this.baseTs);
    // Nothing left to play, so no later frame or seek has to reach the end.
    if (this.elapsed >= this.endTs - this.baseTs) this.update(this.elapsed);
  }

  append(events: readonly AnyEvent[]): void {
    // Count the time up to now against the old end, so a wait for this batch
    // doesn't skip into it.
    if (this.playing) this.advance();

    const fresh = this.withoutRepeats(events);
    if (fresh.length === 0) return;
    const first = this.held.length === 0;
    this.insert(fresh);
    if (this.currentMode === "follow" && (first || !this.playing)) {
      this.elapsed = Math.max(this.elapsed, this.livePosition());
    }
    this.emit("append", fresh);
  }

  private rel(event: AnyEvent): number {
    return event.ts - this.baseTs;
  }

  /** Where follow mode starts, and where it jumps to when it falls behind. */
  private livePosition(): number {
    return Math.max(0, this.durationMs - this.liveDelayMs);
  }

  private setMode(mode: ReplayMode): void {
    if (mode === this.currentMode) return;
    this.currentMode = mode;
    this.emit("mode", mode);
  }

  private emit<K extends keyof ReplayEventMap>(
    type: K,
    ...args: Parameters<ReplayEventMap[K]>
  ): void {
    for (const cb of this.listeners[type]) {
      (cb as (...args: Parameters<ReplayEventMap[K]>) => void)(...args);
    }
  }

  private rewind(): void {
    this.moves++;
    this.driver.reset();
    this.cursor = 0;
    this.elapsed = 0;
    this.completed = false;
  }

  private halt(): void {
    if (!this.playing) return;
    this.playing = false;
    if (this.rafId !== null) {
      this.env.cancelFrame(this.rafId);
      this.rafId = null;
    }
    this.emit("playing", false);
  }

  private schedule(): void {
    this.rafId = this.env.requestFrame(() => {
      this.rafId = null;
      if (!this.playing) return;
      this.tick();
      // A callback may have restarted playback, which scheduled its own frame.
      if (this.playing && this.rafId === null) this.schedule();
    });
  }

  private tick(): void {
    this.advance();
    if (this.held.length === 0) return;
    if (this.currentMode === "follow" && this.durationMs - this.elapsed > 2 * this.liveDelayMs) {
      this.elapsed = this.livePosition();
    }
    this.moveTo(this.elapsed, true);
  }

  /**
   * Move the playhead by the wall-clock time since the last call, up to the end.
   * The next {@link update} applies the events it passed.
   */
  private advance(): void {
    const wall = this.env.now();
    const next = this.elapsed + (wall - this.lastWall) * this.speed;
    this.lastWall = wall;
    if (this.held.length === 0) return;
    if (this.currentMode === "follow" && this.liveDelayMs === 0) {
      this.grownMs = Math.max(this.grownMs, next);
    }
    this.elapsed = Math.min(next, this.durationMs);
  }

  /**
   * The events of `batch` that aren't held yet, in time order. Only held events of
   * the same millisecond are compared, so the cost doesn't grow with the session.
   */
  private withoutRepeats(batch: readonly AnyEvent[]): AnyEvent[] {
    const sorted = batch.filter((e) => Number.isFinite(e.ts)).sort((a, b) => a.ts - b.ts);
    const fresh: AnyEvent[] = [];
    let ts = NaN;
    let keys = new Set<string>();
    for (const event of sorted) {
      if (event.ts !== ts) {
        ts = event.ts;
        keys = new Set();
        for (let i = this.indexAfter(ts) - 1; i >= 0 && this.held[i]!.ts === ts; i--) {
          keys.add(eventKey(this.held[i]!));
        }
      }
      const key = eventKey(event);
      if (keys.has(key)) continue;
      keys.add(key);
      fresh.push(event);
    }
    return fresh;
  }

  /** Merge `sorted` into the session. Only the events newer than its first one move. */
  private insert(sorted: readonly AnyEvent[]): void {
    if (sorted.length === 0) return;
    if (this.held.length === 0) this.baseTs = sorted[0]!.ts;
    const start = this.indexAfter(sorted[0]!.ts);
    const newer = this.held.splice(start);
    const applied = this.cursor;
    let moved = 0;
    for (const event of sorted) {
      while (moved < newer.length && newer[moved]!.ts <= event.ts) {
        this.held.push(newer[moved++]!);
      }
      // An event after this one has been applied already: too late for this pass.
      if (start + moved < applied) this.cursor++;
      if (event.type === "session_end") this.endTs = Math.min(this.endTs, event.ts);
      this.held.push(event);
    }
    while (moved < newer.length) this.held.push(newer[moved++]!);
  }

  /** The index after the last event at or before `ts`. */
  private indexAfter(ts: number): number {
    let low = 0;
    let high = this.held.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.held[mid]!.ts <= ts) low = mid + 1;
      else high = mid;
    }
    return low;
  }
}
