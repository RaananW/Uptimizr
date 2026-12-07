// The session replay's engine-free model: what is drawn at a playhead time,
// computed from the captured events alone. Both render backends draw exactly
// this, so the replay reads the same on Babylon Lite and on the core fallback.

import type { SceneProxyMesh } from "../../../api";
import type { Vec3Tuple } from "../../lib/panelScene";
import { proxyMeshKey } from "../../lib/sceneProxies";

export type Rgba = readonly [number, number, number, number];

/** Fade window for recently fired interaction rays in birdview replay. */
export const TRAIL_MS = 2200;
/** Window around the playhead in which an event "glows" (bright pulse). */
export const GLOW_MS = 900;
/**
 * How often a live replay re-merges the whole-building scene proxy, so sections
 * the visitor enters after the first paint join the backdrop (ADR 0040).
 */
export const LIVE_BACKDROP_REFRESH_MS = 4000;

/** The orbit camera's opening pose, before the scene bounds frame it. */
export const REPLAY_HOME = { alpha: -Math.PI / 2, beta: 0.22, radius: 12 } as const;
/** The neutral reference grid under the scene. */
export const GROUND = { size: 20, subdivisions: 20, rgb: [0.12, 0.14, 0.18] } as const;
/** The recorded camera's marker (before scaling to the scene). */
export const CAMERA_MARKER = { diameter: 0.35, rgb: [0.6, 0.9, 1] } as const;
export const FRUSTUM_RGB = [0.7, 0.95, 1] as const;
export const CONE = { rgb: [0.4, 0.78, 1], alpha: 0.16, tessellation: 24 } as const;
export const GLOW_RGB = [1, 0.62, 0.2] as const;
export const ACTOR_MARKER_DIAMETER = 0.5;
export const ACTOR_COLORS: readonly (readonly [number, number, number])[] = [
  [0.91, 0.47, 0.98], // fuchsia
  [0.4, 0.95, 0.6], // green
  [0.98, 0.8, 0.3], // amber
  [0.45, 0.85, 1], // sky
];

export interface CameraSample {
  at: number;
  position: Vec3Tuple;
  direction: Vec3Tuple;
  /** Vertical field of view in radians, when captured: sizes the gaze cone. */
  fov?: number;
}

export interface InteractionRay {
  at: number;
  /** Source event type (`pointer_click` | `mesh_interaction`) for per-type filtering. */
  type: string;
  origin: Vec3Tuple;
  hit: Vec3Tuple;
  /** Name of the mesh the ray hit, when known: drives the HTML label highlight. */
  mesh?: string;
  /**
   * Live only: when the ray plays while following live. Events land in batches
   * (an SDK flushes every few seconds), so by the time a click arrives the live
   * playhead is already past `at + TRAIL_MS` and its ray would never be drawn.
   * Clicks that arrive together keep their real spacing; the timeline and
   * scrubbing still use `at`.
   */
  arrivedAt?: number;
}

/** A timestamped world-space position of a tracked scene actor (`node_transform`). */
export interface ActorSample {
  at: number;
  position: Vec3Tuple;
}

/** The slice of a captured event the replay reads. */
export interface ReplayEventLike {
  type: string;
  ts: number;
  [key: string]: unknown;
}

/** The replayable content of a session, with times relative to its first event. */
export interface ReplayTracks {
  /** Events sorted by time. */
  sorted: ReplayEventLike[];
  baseTs: number;
  cameraSamples: CameraSample[];
  rays: InteractionRay[];
  /** Tracked actors (ADR 0027) keyed by `nodeId[/childPath]`, each in time order. */
  actorSamples: Map<string, ActorSample[]>;
}

const tuple = (v: unknown): Vec3Tuple | null => {
  if (!Array.isArray(v) || v.length < 3) return null;
  return [Number(v[0]), Number(v[1]), Number(v[2])];
};

/** The key a `node_transform` tracks under, or `null` when the overview skips it. */
export function actorKey(e: ReplayEventLike): string | null {
  // Bone-tier samples need the live rig, which the abstract proxy scene doesn't
  // have (ADR 0027). A subtree actor (ADR 0033) emits the root with no
  // `childPath` plus one sample per child keyed by `childPath`, so every part
  // tracks on its own.
  if (e.boneId || typeof e.nodeId !== "string") return null;
  return typeof e.childPath === "string" && e.childPath ? `${e.nodeId}/${e.childPath}` : e.nodeId;
}

/**
 * Add `item` to `items`, which are in time order, after any of the same time. A
 * live event can arrive after newer ones, when the SDK's batches overtake each other.
 */
export function insertByTime<T extends { at: number }>(items: T[], item: T): void {
  items.splice(latestIndex(items, item.at) + 1, 0, item);
}

/**
 * Add one event to `tracks`. Camera samples, actor samples and the two kinds of
 * interaction rays are kept; everything else only shows on the timeline.
 * `arrivedAt` places a live ray (see {@link InteractionRay.arrivedAt}).
 * Returns what kind of track it extended, if any, and where in the world.
 */
export function addEvent(
  tracks: ReplayTracks,
  e: ReplayEventLike,
  arrivedAt?: (type: "pointer_click" | "mesh_interaction", at: number) => number,
): { kind: "camera" | "ray" | "actor"; point: Vec3Tuple } | null {
  const at = e.ts - tracks.baseTs;
  // A pick carries no ray, and a click may not: theirs start at the camera.
  const cameraPosition = (): Vec3Tuple | null =>
    findCameraAt(tracks.cameraSamples, at)?.position ?? null;
  if (e.type === "camera_sample") {
    const position = tuple(e.position);
    const direction = tuple(e.direction);
    if (!position || !direction) return null;
    insertByTime(tracks.cameraSamples, {
      at,
      position,
      direction,
      ...(typeof e.fov === "number" ? { fov: e.fov } : {}),
    });
    return { kind: "camera", point: position };
  }
  if (e.type === "node_transform") {
    const key = actorKey(e);
    const position = tuple(e.position);
    if (key === null || !position) return null;
    let samples = tracks.actorSamples.get(key);
    if (!samples) {
      samples = [];
      tracks.actorSamples.set(key, samples);
    }
    insertByTime(samples, { at, position });
    return { kind: "actor", point: position };
  }
  if (e.type === "pointer_click") {
    const hit = tuple(e.hitPoint);
    const origin = tuple((e.ray as { origin?: unknown } | undefined)?.origin) ?? cameraPosition();
    if (!hit || !origin) return null;
    insertByTime(tracks.rays, {
      at,
      ...(arrivedAt ? { arrivedAt: arrivedAt("pointer_click", at) } : {}),
      type: "pointer_click",
      origin: [origin[0], origin[1], origin[2]],
      hit,
      ...(typeof e.hitMesh === "string" && e.hitMesh ? { mesh: e.hitMesh } : {}),
    });
    return { kind: "ray", point: hit };
  }
  if (e.type === "mesh_interaction") {
    const hit = tuple(e.point);
    const origin = cameraPosition();
    if (!hit || !origin) return null;
    insertByTime(tracks.rays, {
      at,
      ...(arrivedAt ? { arrivedAt: arrivedAt("mesh_interaction", at) } : {}),
      type: "mesh_interaction",
      origin: [origin[0], origin[1], origin[2]],
      hit,
      ...(typeof e.mesh === "string" && e.mesh ? { mesh: e.mesh } : {}),
    });
    return { kind: "ray", point: hit };
  }
  return null;
}

/**
 * Precompute the camera samples, interaction rays and actor tracks of a session,
 * so drawing is deterministic under seek and play and independent of frame
 * timing. `null` when there is nothing to draw.
 */
export function extractTracks(events: readonly ReplayEventLike[]): ReplayTracks | null {
  if (events.length === 0) return null;
  const sorted = [...events].sort((a, b) => a.ts - b.ts);
  const tracks: ReplayTracks = {
    sorted,
    baseTs: sorted[0]!.ts,
    cameraSamples: [],
    rays: [],
    actorSamples: new Map(),
  };
  for (const e of sorted) addEvent(tracks, e);
  if (
    tracks.cameraSamples.length === 0 &&
    tracks.rays.length === 0 &&
    tracks.actorSamples.size === 0
  ) {
    return null;
  }
  return tracks;
}

/** The latest sample at or before `elapsed` (binary search), or `null` before the first. */
function latestIndex(samples: readonly { at: number }[], elapsed: number): number {
  let lo = 0;
  let hi = samples.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]!.at <= elapsed) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/** The recorded camera pose at the playhead (the latest sample, no interpolation). */
export function findCameraAt(
  samples: readonly CameraSample[],
  elapsed: number,
): CameraSample | null {
  const i = latestIndex(samples, elapsed);
  return i >= 0 ? samples[i]! : null;
}

/** An actor's interpolated position at the playhead, or `null` before its first sample. */
export function findActorPos(samples: readonly ActorSample[], elapsed: number): Vec3Tuple | null {
  if (samples.length === 0 || elapsed < samples[0]!.at) return null;
  const i = latestIndex(samples, elapsed);
  if (i < 0) return null;
  const a = samples[i]!;
  const b = samples[i + 1];
  if (!b) return a.position;
  const span = b.at - a.at;
  if (span <= 0) return a.position;
  const t = Math.max(0, Math.min(1, (elapsed - a.at) / span));
  return [
    a.position[0] + (b.position[0] - a.position[0]) * t,
    a.position[1] + (b.position[1] - a.position[1]) * t,
    a.position[2] + (b.position[2] - a.position[2]) * t,
  ];
}

/** The declared actor root of a `nodeId[/childPath]` key. */
export const rootOf = (key: string): string => {
  const i = key.indexOf("/");
  return i === -1 ? key : key.slice(0, i);
};

/**
 * One marker per actor ROOT. A subtree actor streams the root plus one track per
 * child; exploding every child into its own marker turns an articulated character
 * into a scattered cloud of joints, and the birdview only needs "where the
 * character is". Each root follows its bare-root track, or else its richest child
 * track.
 */
export function actorTracks(
  actorSamples: ReadonlyMap<string, ActorSample[]>,
): { root: string; driveKey: string; samples: ActorSample[] }[] {
  const bare = new Map<string, ActorSample[]>();
  const bestChild = new Map<string, { key: string; samples: ActorSample[] }>();
  for (const [key, samples] of actorSamples) {
    if (samples.length === 0) continue;
    const root = rootOf(key);
    if (key === root) {
      bare.set(root, samples);
    } else {
      const cur = bestChild.get(root);
      if (!cur || samples.length > cur.samples.length) bestChild.set(root, { key, samples });
    }
  }
  const out: { root: string; driveKey: string; samples: ActorSample[] }[] = [];
  for (const root of new Set([...bare.keys(), ...bestChild.keys()])) {
    const samples = bare.get(root);
    if (samples) {
      out.push({ root, driveKey: root, samples });
    } else {
      const child = bestChild.get(root)!;
      out.push({ root, driveKey: child.key, samples: child.samples });
    }
  }
  return out;
}

/**
 * Meshes tracked as moving actors (ADR 0033) are drawn only as live markers, so
 * their static proxy boxes are skipped: otherwise a self-moving object appears
 * twice, a frozen box plus the moving dot. Matches the captured `path` (exact, or
 * a suffix for a nested actor root), else the leaf name for proxies that predate
 * paths.
 */
export function movingActorFilter(
  actorKeys: Iterable<string>,
): (m: { name: string; path?: string }) => boolean {
  const keys = new Set(actorKeys);
  const leaves = new Set(Array.from(keys, (k) => k.slice(k.lastIndexOf("/") + 1)));
  return (m) => {
    if (m.path) {
      for (const key of keys) if (m.path === key || m.path.endsWith(`/${key}`)) return true;
    }
    return leaves.has(m.name);
  };
}

/** A proxy mesh's label anchor: the top-center of its AABB. */
export const labelAnchor = (m: SceneProxyMesh): Vec3Tuple => [
  (m.aabb[0] + m.aabb[3]) / 2,
  m.aabb[4],
  (m.aabb[2] + m.aabb[5]) / 2,
];

/**
 * The proxy meshes the backdrop draws, in order: one per `proxyMeshKey` (unnamed
 * meshes must each keep their own box), minus moving actors.
 */
export class ProxySet {
  readonly meshes: SceneProxyMesh[] = [];
  private readonly keys = new Set<string>();
  constructor(private readonly isMovingActor: (m: SceneProxyMesh) => boolean) {}
  /** Add `m` unless it is drawn already or is a moving actor. True when added. */
  add(m: SceneProxyMesh): boolean {
    const key = proxyMeshKey(m);
    if (this.keys.has(key) || this.isMovingActor(m)) return false;
    this.keys.add(key);
    this.meshes.push(m);
    return true;
  }
}

/** Scene bounds, grown as data arrives. */
export class Bounds {
  min: Vec3Tuple = [Infinity, Infinity, Infinity];
  max: Vec3Tuple = [-Infinity, -Infinity, -Infinity];
  grow(p: readonly number[]): void {
    for (let i = 0; i < 3; i++) {
      this.min[i] = Math.min(this.min[i]!, p[i]!);
      this.max[i] = Math.max(this.max[i]!, p[i]!);
    }
  }
  get empty(): boolean {
    return !Number.isFinite(this.min[0]);
  }
  get center(): Vec3Tuple {
    return [
      (this.min[0] + this.max[0]) / 2,
      (this.min[1] + this.max[1]) / 2,
      (this.min[2] + this.max[2]) / 2,
    ];
  }
  /** The diagonal length, 0 while empty. */
  get span(): number {
    if (this.empty) return 0;
    return Math.hypot(
      this.max[0] - this.min[0],
      this.max[1] - this.min[1],
      this.max[2] - this.min[2],
    );
  }
}

/** Grow `bounds` over everything a session draws, including the proxy AABBs. */
export function sessionBounds(tracks: ReplayTracks, proxies: readonly SceneProxyMesh[]): Bounds {
  const bounds = new Bounds();
  for (const s of tracks.cameraSamples) bounds.grow(s.position);
  for (const r of tracks.rays) {
    bounds.grow(r.origin);
    bounds.grow(r.hit);
  }
  for (const arr of tracks.actorSamples.values()) for (const s of arr) bounds.grow(s.position);
  // The proxy AABBs make the opening frame fit the whole scene, not just where
  // the camera and clicks happened to land.
  for (const m of proxies) {
    bounds.grow(m.aabb.slice(0, 3));
    bounds.grow(m.aabb.slice(3, 6));
  }
  return bounds;
}

/** A full orbit-camera pose (Babylon's left-handed spherical convention). */
export interface OrbitPose {
  target: Vec3Tuple;
  alpha: number;
  beta: number;
  radius: number;
}

/**
 * The orbit pose that frames `bounds`: aimed at their center from a distance that
 * fits them, viewed from the direction of the home camera's position. (Re-aiming
 * keeps the camera where it stood and re-derives its angles, as Babylon's
 * `setTarget` does, then moves it in to the framing radius.)
 */
export function orbitFraming(bounds: Bounds): OrbitPose {
  const span = bounds.span * 1.3;
  const radius = Number.isFinite(span) ? Math.max(8, span) : 12;
  const target = bounds.center;
  const { alpha, beta, radius: r } = REPLAY_HOME;
  // pos = target + r·(cos α·sin β, cos β, sin α·sin β); home target is the origin.
  const x = r * Math.cos(alpha) * Math.sin(beta) - target[0];
  const y = r * Math.cos(beta) - target[1];
  const z = r * Math.sin(alpha) * Math.sin(beta) - target[2];
  const d = Math.hypot(x, y, z);
  if (d < 1e-9) return { target, alpha, beta, radius };
  return {
    target,
    alpha: Math.atan2(z, x),
    beta: Math.acos(Math.max(-1, Math.min(1, y / d))),
    radius,
  };
}

/**
 * The camera marker's scale and the gaze cone's length for a scene of `span`, so
 * both stay legible in a large world and don't dwarf a small one.
 */
export function markerSizing(span: number): { markerScale: number; coneReach: number } {
  const diameter = Math.min(Math.max(span * 0.035, 0.45), Math.max(0.45, span * 0.18));
  return {
    markerScale: diameter / CAMERA_MARKER.diameter,
    coneReach: Math.max(span * 0.16, diameter * 3.2, 1.4),
  };
}

/** What the recorded camera looks like at the playhead. */
export interface CameraPose {
  position: Vec3Tuple;
  /** The end of the gaze line, `coneReach` along the view direction. */
  tip: Vec3Tuple;
  /** Unit view direction. */
  direction: Vec3Tuple;
  /** Gaze-cone length. */
  reach: number;
  /** Gaze-cone base radius, from the vertical fov half-angle. */
  coneRadius: number;
  /** Vertical fov in radians (defaults to 60°). */
  fov: number;
}

export function cameraPose(sample: CameraSample, coneReach: number): CameraPose {
  const d = sample.direction;
  const len = Math.hypot(d[0], d[1], d[2]) || 1;
  const direction: Vec3Tuple = [d[0] / len, d[1] / len, d[2] / len];
  const p = sample.position;
  const fov = sample.fov && sample.fov > 0 ? sample.fov : Math.PI / 3;
  return {
    position: p,
    tip: [
      p[0] + direction[0] * coneReach,
      p[1] + direction[1] * coneReach,
      p[2] + direction[2] * coneReach,
    ],
    direction,
    reach: coneReach,
    coneRadius: coneReach * Math.tan(fov / 2),
    fov,
  };
}

/** The rotation (x, y, z, w) taking local +Y onto unit `dir` (roll-free: the cone is round). */
export function quatYTo(dir: Vec3Tuple): [number, number, number, number] {
  const dot = dir[1];
  if (dot < -0.999999) return [1, 0, 0, 0]; // straight down: half a turn about X
  // Shortest arc: axis = y × dir, w = 1 + y·dir, then normalize.
  const x = dir[2];
  const z = -dir[0];
  const w = 1 + dot;
  const n = Math.hypot(x, z, w);
  return [x / n, 0, z / n, w / n];
}

/**
 * The gaze cone's transform for a unit cylinder along Y with its apex at +Y (the
 * Babylon cylinder with `diameterTop: 0`): apex on the camera, base `reach` along
 * the view direction, base radius `coneRadius`.
 */
export function coneTransform(pose: CameraPose): {
  position: Vec3Tuple;
  rotation: [number, number, number, number];
  scaling: Vec3Tuple;
} {
  const { position: p, direction: d, reach } = pose;
  return {
    position: [p[0] + (d[0] * reach) / 2, p[1] + (d[1] * reach) / 2, p[2] + (d[2] * reach) / 2],
    rotation: quatYTo([-d[0], -d[1], -d[2]]),
    scaling: [pose.coneRadius * 2, reach, pose.coneRadius * 2],
  };
}

/** A colored line segment. */
export interface Segment {
  a: Vec3Tuple;
  b: Vec3Tuple;
  rgba: Rgba;
}

/** A three-axis cross of half-size `s` at `p`. */
export function cross(p: Vec3Tuple, s: number, rgba: Rgba): Segment[] {
  const [x, y, z] = p;
  return [
    { a: [x - s, y, z], b: [x + s, y, z], rgba },
    { a: [x, y - s, z], b: [x, y + s, z], rgba },
    { a: [x, y, z - s], b: [x, y, z + s], rgba },
  ];
}

const PICK_MARK: Rgba = [0.45, 0.85, 1, 0.32];
const CLICK_MARK: Rgba = [1, 0.7, 0.35, 0.32];

/**
 * A faint cross at every click and pick hit, always shown, so the whole
 * interaction footprint stays readable even when paused far from an event.
 * Scaled to the scene like the camera marker.
 */
export function persistentMarks(
  rays: readonly InteractionRay[],
  hidden: ReadonlySet<string>,
  markerScale: number,
): Segment[] {
  const s = 0.1 * markerScale * 0.8;
  const out: Segment[] = [];
  for (const r of rays) {
    if (hidden.has(r.type)) continue;
    out.push(...cross(r.hit, s, r.type === "mesh_interaction" ? PICK_MARK : CLICK_MARK));
  }
  return out;
}

/** The glow orb on the brightest, most recent event. */
export interface Glow {
  position: Vec3Tuple;
  scale: number;
  alpha: number;
}

/** The interaction overlay at one playhead time. */
export interface OverlayFrame {
  rays: Segment[];
  hits: Segment[];
  glow: Glow | null;
  /** The mesh hit by the most recent active ray: its HTML label highlights. */
  activeMesh: string | null;
  /** Start times of the click rays that have started to play. */
  clickStarts: number[];
}

/**
 * The interaction overlay at `elapsed`: rays fired in the last {@link TRAIL_MS}
 * fade out, with a cross at each hit, and the freshest one within {@link GLOW_MS}
 * glows. `shownAt` gives the time a ray plays from.
 */
export function overlayAt(
  rays: readonly InteractionRay[],
  elapsed: number,
  hidden: ReadonlySet<string>,
  markerScale: number,
  shownAt: (r: InteractionRay) => number,
): OverlayFrame {
  const frame: OverlayFrame = {
    rays: [],
    hits: [],
    glow: null,
    activeMesh: null,
    clickStarts: [],
  };
  let glowT = -1;
  let glowHit: Vec3Tuple | null = null;
  let activeAt = -Infinity;
  for (const r of rays) {
    if (hidden.has(r.type)) continue;
    const t0 = shownAt(r);
    if (r.type === "pointer_click" && t0 <= elapsed) frame.clickStarts.push(t0);
    if (t0 > elapsed || t0 < elapsed - TRAIL_MS) continue;
    const age = elapsed - t0;
    const t = Math.max(0, Math.min(1, 1 - age / TRAIL_MS));
    frame.rays.push({ a: r.origin, b: r.hit, rgba: [1, 0.62, 0.2, 0.18 + 0.72 * t] });
    frame.hits.push(
      ...cross(r.hit, (0.12 + 0.08 * t) * markerScale * 0.8, [1, 0.78, 0.42, 0.22 + 0.72 * t]),
    );
    if (age <= GLOW_MS) {
      const gt = 1 - age / GLOW_MS;
      if (gt > glowT) {
        glowT = gt;
        glowHit = r.hit;
      }
    }
    if (r.mesh && t0 > activeAt) {
      activeAt = t0;
      frame.activeMesh = r.mesh;
    }
  }
  if (glowHit) {
    frame.glow = {
      position: glowHit,
      scale: (0.25 + 0.9 * glowT) * markerScale * 0.6,
      alpha: 0.12 + 0.5 * glowT,
    };
  }
  return frame;
}

/**
 * Whether a proxy or actor label names the highlighted mesh: exact, leaf name, or
 * a path suffix either way (event mesh names and proxy names may differ in path).
 */
export function labelMatches(highlighted: string | null, name: string): boolean {
  if (!highlighted) return false;
  if (highlighted === name) return true;
  const leaf = (s: string) => s.slice(s.lastIndexOf("/") + 1);
  return (
    leaf(highlighted) === leaf(name) ||
    name.endsWith(`/${highlighted}`) ||
    highlighted.endsWith(`/${name}`)
  );
}

/** A label to place over the canvas, at its anchor's screen point. */
export interface LabelCandidate {
  x: number;
  y: number;
  w: number;
  h: number;
  /** The upward offset in the label's transform, in % of its height. */
  liftPct: number;
  highlighted: boolean;
}

/**
 * Declutter labels: place them top to bottom, nudging each below any placed label
 * it overlaps, so co-located meshes (a glTF car's many sub-meshes sharing a base
 * position) form a readable stack instead of an illegible pile. Highlighted labels
 * go first so they keep their anchor. Returns each candidate's downward nudge in
 * pixels, in input order. O(n²) over a small label set.
 */
export function declutterLabels(cands: readonly LabelCandidate[]): number[] {
  const order = cands.map((_, i) => i);
  order.sort((i, j) => {
    const a = cands[i]!;
    const b = cands[j]!;
    return a.highlighted !== b.highlighted ? (a.highlighted ? -1 : 1) : a.y - b.y || a.x - b.x;
  });
  const placed: { left: number; right: number; top: number; bottom: number }[] = [];
  const nudges = new Array<number>(cands.length).fill(0);
  const GAP = 1;
  for (const i of order) {
    const c = cands[i]!;
    const left = c.x - c.w / 2;
    const right = c.x + c.w / 2;
    const naturalTop = c.y - (c.liftPct / 100) * c.h;
    let top = naturalTop;
    let bumped = true;
    let guard = 0;
    while (bumped && guard++ < 256) {
      bumped = false;
      for (const q of placed) {
        if (left < q.right && right > q.left && top < q.bottom && top + c.h > q.top) {
          top = q.bottom + GAP;
          bumped = true;
        }
      }
    }
    placed.push({ left, right, top, bottom: top + c.h });
    nudges[i] = top - naturalTop;
  }
  return nudges;
}
