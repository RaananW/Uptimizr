// The replay's event-timeline overview and clock formatting. Engine-free.

/** A single lane in the event-timeline overview: a named, color-coded channel. */
export interface TimelineLane {
  key: string;
  label: string;
  color: string;
  /** Event positions as fractions of the session duration, in `[0, 1]`. */
  marks: number[];
}

/**
 * Event categories shown as stacked, color-coded lanes beneath the scrubber.
 * Order is top-to-bottom; the first lane whose `types` contains an event wins, so
 * sparse, high-signal channels (clicks) are listed before dense ones (pointer).
 */
export const TIMELINE_LANES: ReadonlyArray<{
  key: string;
  label: string;
  color: string;
  types: ReadonlySet<string>;
}> = [
  {
    key: "interaction",
    label: "Clicks & picks",
    color: "#fb923c",
    types: new Set(["pointer_click", "mesh_interaction"]),
  },
  {
    key: "actors",
    label: "Scene actors",
    color: "#e879f9",
    types: new Set(["node_transform"]),
  },
  { key: "custom", label: "Custom", color: "#34d399", types: new Set(["custom"]) },
  { key: "camera", label: "Camera", color: "#38bdf8", types: new Set(["camera_sample"]) },
  {
    key: "pointer",
    label: "Pointer",
    color: "#94a3b8",
    types: new Set(["pointer_move", "pointer_down", "pointer_up"]),
  },
  { key: "perf", label: "Perf", color: "#a78bfa", types: new Set(["frame_perf"]) },
  {
    key: "lifecycle",
    label: "Lifecycle",
    color: "#f472b6",
    types: new Set([
      "session_start",
      "session_end",
      "scene_change",
      "focus_change",
      "visibility_change",
      "viewport_resize",
      "context_lost",
      "context_restored",
      "runtime_error",
      "capability_change",
      "input_action",
      "resource_sample",
      "compile_stall",
      "mesh_visibility",
      "hover_dwell",
    ]),
  },
];

/**
 * Bucket the event stream into the {@link TIMELINE_LANES} for the overview strip.
 * Positions are deduped per lane at a fixed resolution so dense channels
 * (camera/pointer/perf at 10s of Hz) never render thousands of DOM nodes.
 */
export function buildTimeline(
  events: ReadonlyArray<{ type: string; ts: number }>,
  baseTs: number,
  durationMs: number,
): TimelineLane[] {
  const span = Math.max(1, durationMs);
  const RESOLUTION = 600;
  const laneOf = new Map<string, number>();
  TIMELINE_LANES.forEach((lane, i) => {
    for (const t of lane.types) laneOf.set(t, i);
  });
  const seen = TIMELINE_LANES.map(() => new Set<number>());
  for (const e of events) {
    const idx = laneOf.get(e.type);
    if (idx === undefined) continue;
    const frac = Math.min(1, Math.max(0, (e.ts - baseTs) / span));
    seen[idx]!.add(Math.round(frac * RESOLUTION));
  }
  return TIMELINE_LANES.map((lane, i) => ({
    key: lane.key,
    label: lane.label,
    color: lane.color,
    marks: [...seen[i]!].sort((a, b) => a - b).map((b) => b / RESOLUTION),
  })).filter((lane) => lane.marks.length > 0);
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * Shorten a label for the floating overlay: use the leaf segment of a
 * `nodeId/childPath` key (the meaningful node name) and cap it at 20 chars with
 * an ellipsis so deep subtree actors don't paint long, overlapping strings. The
 * full key stays available via the element's `title` (hover) tooltip.
 */
const MAX_LABEL_CHARS = 20;
export function shortLabel(name: string): string {
  const leaf = name.slice(name.lastIndexOf("/") + 1);
  return leaf.length > MAX_LABEL_CHARS ? `${leaf.slice(0, MAX_LABEL_CHARS - 1)}…` : leaf;
}
