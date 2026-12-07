import type { AnyEvent } from "@uptimizr/schema";

/** What is marked on the timeline, in drawing order: an error is drawn over everything else. */
export const MARK_KINDS = ["scene", "interaction", "custom", "error"] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

/** The timeline is this wide, whatever its size in pixels. Marks in one column are one line. */
export const COLUMNS = 1000;

function kindOf(event: AnyEvent): MarkKind | undefined {
  switch (event.type) {
    case "pointer_click":
    case "ar_placement":
      return "interaction";
    case "mesh_interaction":
      return event.kind === "hover" ? undefined : "interaction";
    case "custom":
      return "custom";
    case "scene_change":
      return "scene";
    case "runtime_error":
    case "context_lost":
      return "error";
    case "graphics_diagnostic":
      return event.severity === "error" || event.severity === "fatal" ? "error" : undefined;
    default:
      return undefined;
  }
}

/** Finds the events worth a mark, and draws them as one SVG path per kind. */
export class Marks {
  private readonly times = new Map<MarkKind, number[]>(MARK_KINDS.map((kind) => [kind, []]));
  private readonly columns = new Map<MarkKind, Set<number>>();
  private drawnMs = 0;
  private stale = true;

  add(events: readonly AnyEvent[], startTs: number): void {
    for (const event of events) {
      const kind = kindOf(event);
      if (!kind) continue;
      // An event that arrived too late to be time zero plays at the start.
      this.times.get(kind)!.push(Math.max(0, event.ts - startTs));
      this.stale = true;
    }
  }

  /** The path of each kind, or null if nothing would move by a whole column since the last call. */
  draw(durationMs: number): Map<MarkKind, string> | null {
    if (!this.stale && Math.abs(durationMs - this.drawnMs) * COLUMNS <= this.drawnMs) return null;
    this.stale = false;
    this.drawnMs = durationMs;
    const paths = new Map<MarkKind, string>();
    for (const [kind, times] of this.times) {
      const columns = new Set<number>();
      for (const time of times) {
        columns.add(Math.round((Math.min(time, durationMs) / Math.max(1, durationMs)) * COLUMNS));
      }
      this.columns.set(kind, columns);
      const top = kind === "error" ? 0 : 0.3; // not told apart by color alone
      paths.set(kind, Array.from(columns, (x) => `M${x} ${top}V1`).join(""));
    }
    return paths;
  }

  /** The kinds drawn within `reach` columns of `column`. */
  near(column: number, reach: number): MarkKind[] {
    return MARK_KINDS.filter((kind) =>
      [...(this.columns.get(kind) ?? [])].some((x) => Math.abs(x - column) <= reach),
    );
  }
}
