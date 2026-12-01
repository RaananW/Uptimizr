// Engine-agnostic geometry for the gaze→mesh flow panel (design §7.5 / §7.8).
// Both render backends draw exactly the nodes, tubes and stems these pure
// functions return, so they can't disagree about layout, size or color.

import type { FlowLink, SceneProxyMesh } from "../../../api";
import { heatRgb } from "../../../heat";
import type {
  FlowStandpoint,
  TwoStageGraph,
  TwoStageKind,
  TwoStageRibbon,
} from "../../lib/flowGraph";
import { aabbCenter, type Vec3Tuple } from "../../lib/panelScene";

/** Sentinel select value meaning "no filter applied". */
export const ALL = "__all__";

export function sourceKey(azimuthBin: number, elevationBin: number): string {
  return `${azimuthBin}|${elevationBin}`;
}

function meshHash(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/** A sphere node. A `null` label means it isn't picked (no hover, no focus). */
export interface FlowNode {
  pos: Vec3Tuple;
  diameter: number;
  segments: number;
  rgb: Vec3Tuple;
  alpha: number;
  label: string | null;
}

/** A tube along a curve, labelled for hover. */
export interface FlowTube {
  path: Vec3Tuple[];
  radius: number;
  rgb: Vec3Tuple;
  alpha: number;
  label: string;
}

/** A plain line segment (the standpoint pin's stem). */
export interface FlowStem {
  from: Vec3Tuple;
  to: Vec3Tuple;
  rgb: Vec3Tuple;
}

/** Everything one data sync draws. */
export interface FlowContent {
  nodes: FlowNode[];
  tubes: FlowTube[];
  stems: FlowStem[];
}

/** Orbit pose. */
export interface FlowHome {
  target: Vec3Tuple;
  alpha: number;
  beta: number;
  radius: number;
}

export const FLOW_LIGHT: Vec3Tuple = [0.3, 1, 0.2];
/** The faint source dome (aggregate mode). */
export const SOURCE_DOME_RGB: Vec3Tuple = [0.16, 0.2, 0.28];
export const SOURCE_DOME_ALPHA = 0.35;
export const SOURCE_DOME_SEGMENTS = 20;

/** Quadratic Bézier from `a` to `b` through `ctrl`, `seg` steps. */
function bezier(a: Vec3Tuple, ctrl: Vec3Tuple, b: Vec3Tuple, seg: number): Vec3Tuple[] {
  const out: Vec3Tuple[] = [];
  for (let i = 0; i <= seg; i++) {
    const t = i / seg;
    const omt = 1 - t;
    out.push([
      omt * omt * a[0] + 2 * omt * t * ctrl[0] + t * t * b[0],
      omt * omt * a[1] + 2 * omt * t * ctrl[1] + t * t * b[1],
      omt * omt * a[2] + 2 * omt * t * ctrl[2] + t * t * b[2],
    ]);
  }
  return out;
}

// --- two-stage (§7.8 slice 3) ------------------------------------------------

/** Fixed framing: the three-column layout is centered on the origin. */
export const TWO_STAGE_HOME: FlowHome = {
  target: [0, 0, 0],
  alpha: Math.PI / 2,
  beta: Math.PI / 2.4,
  radius: 8.5,
};

const NODE_RGB: Record<TwoStageKind, Vec3Tuple> = {
  standpoint: [0.95, 0.45, 0.95],
  gaze: [0.45, 0.75, 1],
  mesh: [1, 0.82, 0.42],
};
const NODE_SIZE: Record<TwoStageKind, number> = { standpoint: 0.26, gaze: 0.13, mesh: 0.22 };

/** The focus gates of the two-stage view. */
export interface TwoStageFocus {
  standpoint: string;
  source: string;
  mesh: string;
}

/** Standpoint → gaze sector → mesh: one node per column entry, one tube per ribbon. */
export function twoStageContent(graph: TwoStageGraph, focus: TwoStageFocus): FlowContent {
  const content: FlowContent = { nodes: [], tubes: [], stems: [] };
  if (graph.ribbons.length === 0) return content;

  const ribbonActive = (r: TwoStageRibbon): boolean =>
    (focus.standpoint === ALL || r.standpointId === focus.standpoint) &&
    (focus.source === ALL || sourceKey(r.azimuthBin, r.elevationBin) === focus.source) &&
    (focus.mesh === ALL || r.meshId === focus.mesh);
  const anyFocus = focus.standpoint !== ALL || focus.source !== ALL || focus.mesh !== ALL;

  const activeNodes = new Set<string>();
  for (const r of graph.ribbons) {
    if (!ribbonActive(r)) continue;
    activeNodes.add(r.standpointId);
    activeNodes.add(r.gazeId);
    activeNodes.add(r.meshId);
  }

  const allNodes = [...graph.standpoints, ...graph.gazes, ...graph.meshes];
  const posById = new Map(allNodes.map((n) => [n.id, n.pos]));
  const labelById = new Map(allNodes.map((n) => [n.id, n.label]));
  for (const n of allNodes) {
    content.nodes.push({
      pos: n.pos,
      diameter: NODE_SIZE[n.kind],
      segments: 8,
      rgb: NODE_RGB[n.kind],
      alpha: !anyFocus || activeNodes.has(n.id) ? 1 : 0.2,
      label: n.label,
    });
  }

  for (const r of graph.ribbons) {
    const sp = posById.get(r.standpointId);
    const gaze = posById.get(r.gazeId);
    const mesh = posById.get(r.meshId);
    if (!sp || !gaze || !mesh) continue;
    const intensity = r.count / graph.maxCount;
    const lift = 0.18 + intensity * 0.5;
    const arc = (a: Vec3Tuple, b: Vec3Tuple) =>
      bezier(a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + lift, (a[2] + b[2]) / 2], b, 12);
    const isActive = ribbonActive(r);
    content.tubes.push({
      path: [...arc(sp, gaze), ...arc(gaze, mesh).slice(1)],
      radius: (isActive ? 1 : 0.4) * (0.012 + 0.04 * intensity),
      rgb: heatRgb(intensity),
      alpha: isActive ? 0.35 + 0.65 * intensity : anyFocus ? 0.06 : 0.18,
      label: labelById.get(r.meshId) ?? r.meshId,
    });
  }
  return content;
}

// --- aggregate (§7.5) ----------------------------------------------------------

/** Mesh target positions: proxy AABB centers, else a stable ring for unregistered meshes. */
function targetPositions(
  proxies: readonly SceneProxyMesh[],
  meshCounts: readonly (readonly [string, number])[],
): Map<string, Vec3Tuple> {
  const byProxy = new Map<string, Vec3Tuple>();
  for (const m of proxies) byProxy.set(m.name, aabbCenter(m.aabb));
  const target = new Map<string, Vec3Tuple>();
  const ringNames = meshCounts.map(([name]) => name).filter((name) => !byProxy.has(name));
  const ringR = 2.2;
  const ringY = -0.35;
  for (let i = 0; i < ringNames.length; i++) {
    const name = ringNames[i]!;
    const h = meshHash(name);
    const a = (i / Math.max(1, ringNames.length)) * Math.PI * 2 + ((h % 100) / 100) * 0.35;
    target.set(name, [Math.cos(a) * ringR, ringY + ((h % 7) - 3) * 0.06, Math.sin(a) * ringR]);
  }
  for (const [name, pos] of byProxy) target.set(name, pos);
  return target;
}

/** The aggregate view's coordinate system, frozen at build so refreshes never move it. */
export interface AggregateFraming {
  home: FlowHome;
  center: Vec3Tuple;
  /** Radius of the source (direction) dome around `center`. */
  sourceRadius: number;
  /** Node/tube size multiplier, so links stay visible on large scenes. */
  sizeScale: number;
}

export function frameAggregate(
  proxies: readonly SceneProxyMesh[],
  meshCounts: readonly (readonly [string, number])[],
): AggregateFraming {
  const targets = [...targetPositions(proxies, meshCounts).values()];
  const n = Math.max(1, targets.length);
  const center: Vec3Tuple = [0, 0, 0];
  for (const p of targets) {
    center[0] += p[0] / n;
    center[1] += p[1] / n;
    center[2] += p[2] / n;
  }
  let extent = 1.8;
  for (const p of targets) {
    extent = Math.max(extent, Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]));
  }
  return {
    home: { target: center, alpha: Math.PI / 4, beta: Math.PI / 3, radius: extent * 3.4 },
    center,
    sourceRadius: extent * 0.75 + 1,
    sizeScale: Math.max(1, extent / 1.8),
  };
}

/** The inputs of one aggregate repaint. */
export interface AggregateInputs {
  links: readonly FlowLink[];
  proxies: readonly SceneProxyMesh[];
  meshCounts: readonly (readonly [string, number])[];
  gridSize: number;
  sourceFocus: string;
  meshFocus: string;
  selectedStandpoint: FlowStandpoint | null;
}

/**
 * Direction-bin sources on the dome → mesh targets, one tube per link, plus a
 * pin at the selected standpoint's averaged origin (§7.8 slice 2).
 */
export function aggregateContent(framing: AggregateFraming, input: AggregateInputs): FlowContent {
  const content: FlowContent = { nodes: [], tubes: [], stems: [] };
  const { links, gridSize, sourceFocus, meshFocus } = input;
  if (links.length === 0) return content;
  const { center, sourceRadius, sizeScale } = framing;
  const target = targetPositions(input.proxies, input.meshCounts);
  const maxCount = links.reduce((m, l) => Math.max(m, l.count), 1);

  const matchesFocus = (l: FlowLink) =>
    (sourceFocus === ALL || sourceKey(l.azimuth_bin, l.elevation_bin) === sourceFocus) &&
    (meshFocus === ALL || l.mesh === meshFocus);
  const unfocused = meshFocus === ALL && sourceFocus === ALL;
  const activeSource = new Set<string>();
  const activeMesh = new Set<string>();
  for (const l of links) {
    if (!matchesFocus(l)) continue;
    activeSource.add(sourceKey(l.azimuth_bin, l.elevation_bin));
    activeMesh.add(l.mesh);
  }

  const sourceSeen = new Set<string>();
  const targetSeen = new Set<string>();
  const n = gridSize > 0 ? gridSize : 1;
  for (const link of links) {
    const key = sourceKey(link.azimuth_bin, link.elevation_bin);
    const dst = target.get(link.mesh);
    if (!dst) continue;
    const isActive = matchesFocus(link);

    const az = ((link.azimuth_bin + 0.5) / n) * Math.PI * 2 - Math.PI;
    const el = ((link.elevation_bin + 0.5) / n) * Math.PI - Math.PI / 2;
    const ce = Math.cos(el);
    const src: Vec3Tuple = [
      center[0] + ce * Math.cos(az) * sourceRadius,
      center[1] + Math.sin(el) * sourceRadius,
      center[2] + ce * Math.sin(az) * sourceRadius,
    ];

    if (!sourceSeen.has(key)) {
      sourceSeen.add(key);
      content.nodes.push({
        pos: src,
        diameter: 0.12 * sizeScale,
        segments: 6,
        rgb: [0.45, 0.75, 1],
        alpha: activeSource.has(key) || unfocused ? 1 : 0.22,
        label: null,
      });
    }
    if (!targetSeen.has(link.mesh)) {
      targetSeen.add(link.mesh);
      content.nodes.push({
        pos: dst,
        diameter: 0.2 * sizeScale,
        segments: 7,
        rgb: [1, 0.82, 0.42],
        alpha: activeMesh.has(link.mesh) || unfocused ? 1 : 0.22,
        label: link.mesh,
      });
    }

    // Arc outward from the dome center so links don't cut through it.
    const mid: Vec3Tuple = [(src[0] + dst[0]) / 2, (src[1] + dst[1]) / 2, (src[2] + dst[2]) / 2];
    const off: Vec3Tuple = [mid[0] - center[0], mid[1] - center[1], mid[2] - center[2]];
    const len = Math.hypot(off[0], off[1], off[2]);
    const [nx, ny, nz] = len > 1e-6 ? [off[0] / len, off[1] / len, off[2] / len] : [0, 1, 0];
    const lift = (0.35 + (link.count / maxCount) * 0.75) * sizeScale;
    const ctrl: Vec3Tuple = [
      mid[0] + nx * lift,
      mid[1] + ny * lift + 0.12 * sizeScale,
      mid[2] + nz * lift,
    ];
    const intensity = link.count / maxCount;
    content.tubes.push({
      path: bezier(src, ctrl, dst, 18),
      radius: (isActive ? 1 : 0.4) * (0.012 + 0.04 * intensity) * sizeScale,
      rgb: heatRgb(intensity),
      alpha: isActive ? 0.35 + 0.65 * intensity : 0.08,
      label: link.mesh,
    });
  }

  const origin = input.selectedStandpoint?.origin;
  if (origin) {
    const pin: Vec3Tuple = [origin[0], origin[1], origin[2]];
    const rgb: Vec3Tuple = [0.95, 0.45, 0.95];
    content.nodes.push({
      pos: pin,
      diameter: 0.26 * sizeScale,
      segments: 10,
      rgb,
      alpha: 1,
      label: null,
    });
    content.stems.push({ from: pin, to: [pin[0], center[1], pin[2]], rgb });
  }
  return content;
}
