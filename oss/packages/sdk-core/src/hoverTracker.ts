import type { InputSource } from "@uptimizr/schema";
import { PICK_FAILED } from "./pickGuard.js";

/**
 * Hover hesitation (`hover_dwell`) for connectors whose picks are synchronous (three.js,
 * PlayCanvas, Babylon.js).
 *
 * An episode runs while the pointer rests on one mesh. It is reported only if it lasted
 * long enough and the user never acted on the mesh: a press or click means deliberate
 * engagement, not hesitation.
 *
 * Hover picks at most once per interval (#416). A move in between only waits, and the
 * latest one is picked once the interval allows, so a pointer that comes to rest is always
 * resolved. Its own time is kept, because that is when the pointer reached the mesh.
 *
 * A pick can also fail ({@link PICK_FAILED}). Then the pointer may have been anywhere, so
 * a hover that spans the failure is left out rather than reported with a time nobody
 * measured.
 */

/** What a pick found: `mesh` is unset over empty space. */
export interface HoverPick {
  mesh?: string | undefined;
  /** Texture coordinate of the hit, where the engine has one. */
  uv?: [number, number] | undefined;
}

/** A finished hover, as reported in a `hover_dwell`. */
export interface HoverEpisode {
  mesh: string;
  dwellMs: number;
  source?: InputSource;
  uv?: [number, number];
}

export interface HoverTrackerOptions<Move> {
  /** The collector's clock, in ms. */
  now: () => number;
  /** Shortest hover worth reporting, in ms. */
  minDwellMs: number;
  /** Shortest time between two hover picks, in ms. */
  pickIntervalMs: number;
  /** The only meshes to track. Unset tracks all. */
  meshes?: ReadonlySet<string> | null | undefined;
  /** Pick at a move that waited. */
  pick: (move: Move) => HoverPick | typeof PICK_FAILED;
  /** Receives each hover worth reporting. */
  report: (episode: HoverEpisode) => void;
}

/** See {@link createHoverTracker}. */
export interface HoverTracker<Move> {
  /** Whether the interval allows a hover pick now. */
  isDue(): boolean;
  /** Whether a move waits for its pick. */
  isWaiting(): boolean;
  /** Remember a move at time `at` that is not picked now. It replaces one that waits. */
  defer(at: number, move: Move, source: InputSource | undefined): void;
  /** Pick the waiting move, if there is one. */
  resolve(): void;
  /**
   * Call before handling a move. A move still waiting after a whole interval means that no
   * frame ran (a hidden tab), and that time must not count as dwell.
   */
  resolveOverdue(): void;
  /** A move at time `at` that was picked right away. */
  moved(
    at: number,
    move: Move,
    source: InputSource | undefined,
    pick: HoverPick | typeof PICK_FAILED,
  ): void;
  /**
   * Use another pick, such as that of a press, for a move without a result. After a move
   * by touch that failed it changes nothing.
   */
  settle(pick: HoverPick | typeof PICK_FAILED): void;
  /** A press or click, and what it hit. */
  acted(pick: HoverPick | typeof PICK_FAILED): void;
  /** Report the hover that is still running. */
  stop(): void;
}

/**
 * Create a tracker for one collector start.
 * @internal Shared by the built-in connectors.
 */
export function createHoverTracker<Move>(options: HoverTrackerOptions<Move>): HoverTracker<Move> {
  const { now, minDwellMs, pickIntervalMs, meshes, pick: pickMove, report } = options;

  let hover:
    | { mesh: string; start: number; acted: boolean; source?: InputSource; uv?: [number, number] }
    | undefined;
  let lastPick = Number.NEGATIVE_INFINITY;
  // The latest move, while nothing has told which mesh it was over.
  let open:
    | {
        move: Move;
        at: number;
        source: InputSource | undefined;
        /** Its own pick failed. It is not tried again, but a press may still settle it. */
        failed: boolean;
        /** A press or click came after it, whose pick failed. */
        acted: boolean;
      }
    | undefined;
  // Time of the first move since the last settled one whose pick failed.
  let unknownSince: number | undefined;
  const isDoubtful = (at: number) => unknownSince !== undefined && unknownSince < at;

  const end = (at: number) => {
    const ended = hover;
    hover = undefined;
    if (!ended || ended.acted || isDoubtful(at)) return;
    const dwellMs = at - ended.start;
    if (dwellMs < minDwellMs) return;
    report({
      mesh: ended.mesh,
      dwellMs,
      ...(ended.source ? { source: ended.source } : {}),
      ...(ended.uv ? { uv: ended.uv } : {}),
    });
  };

  // The pointer was at `pick` at time `at`.
  const apply = (at: number, source: InputSource | undefined, { mesh, uv }: HoverPick) => {
    const target = mesh !== undefined && (!meshes || meshes.has(mesh)) ? mesh : undefined;
    if (hover && hover.mesh === target) {
      // Back on the same mesh after a gap: only the time from here on is known.
      if (isDoubtful(at)) hover.start = at;
      // The latest coordinate shows where the pointer settled (#149).
      if (uv) hover.uv = uv;
    } else {
      end(at);
      if (target !== undefined) {
        hover = {
          mesh: target,
          start: at,
          acted: false,
          ...(source ? { source } : {}),
          ...(uv ? { uv } : {}),
        };
      }
    }
    unknownSince = undefined;
  };

  const settle = (pick: HoverPick | typeof PICK_FAILED) => {
    if (!open || pick === PICK_FAILED) return;
    // A finger lands somewhere new, so its press does not tell where the failed move ended.
    if (open.failed && open.source === "touch") return;
    const { at, source, acted } = open;
    open = undefined;
    lastPick = now();
    apply(at, source, pick);
    if (acted && hover) hover.acted = true;
  };

  /** `open` was picked. */
  const picked = (pick: HoverPick | typeof PICK_FAILED) => {
    lastPick = now();
    if (pick !== PICK_FAILED) return settle(pick);
    if (!open) return;
    open.failed = true;
    unknownSince ??= open.at;
  };

  const isWaiting = () => open !== undefined && !open.failed;
  const resolve = () => {
    if (open && isWaiting()) picked(pickMove(open.move));
  };

  return {
    isDue: () => now() - lastPick >= pickIntervalMs,
    isWaiting,
    defer(at, move, source) {
      open = { move, at, source, failed: false, acted: false };
    },
    resolve,
    resolveOverdue() {
      if (open && now() - open.at > pickIntervalMs) resolve();
    },
    moved(at, move, source, pick) {
      open = { move, at, source, failed: false, acted: false };
      picked(pick);
    },
    settle,
    acted(pick) {
      if (pick === PICK_FAILED) {
        // It may well have hit the hovered mesh, or the one the open move is on, so do not
        // call that hesitation.
        if (hover) hover.acted = true;
        if (open) open.acted = true;
      } else if (hover && pick.mesh === hover.mesh) {
        hover.acted = true;
      }
    },
    stop() {
      // It ends at a move that still waits, which may have left the mesh.
      end(open && isWaiting() ? open.at : now());
      open = undefined;
    },
  };
}
