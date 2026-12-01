// What each hero-demo tab draws, computed from the emulated data alone. Both
// render backends (Babylon Lite and the Babylon core fallback) draw exactly this,
// so the hero looks the same on either. Engine-free.

import { heatRgb } from "./heat.js";
import {
  PROXY_MESHES,
  makeDirectionBins,
  makeFlowLinks,
  makeRays,
  makeVoxels,
  meshCenter,
} from "./data.js";

export type V3 = [number, number, number];
export type Rgb = [number, number, number];
export type Rgba = [number, number, number, number];

/** Dark navy, opaque: the backdrop the dashboard panels use. */
export const CLEAR_RGBA: Rgba = [0.04, 0.05, 0.07, 1];
/** The faint blue-grey wireframe of the proxy boxes. */
export const PROXY_RGBA: Rgba = [0.32, 0.4, 0.52, 0.35];
/** The wireframe of the reference domes. */
export const DOME_RGB: Rgb = [0.16, 0.2, 0.28];
/** The demo's hemispheric light. */
export const LIGHT = {
  direction: [0.3, 1, 0.2] as V3,
  intensity: 0.9,
  ground: [0.1, 0.12, 0.16] as Rgb,
};
/** The orbit camera's opening pose and limits, shared by every tab. */
export const CAMERA = {
  alpha: Math.PI / 4,
  beta: Math.PI / 3,
  radius: 4,
  lowerBetaLimit: 0.15,
  upperBetaLimit: Math.PI - 0.15,
};

/** How a tab frames the camera when it is entered, and how fast it auto-rotates. */
export interface TabView {
  target: V3;
  alpha: number;
  beta: number;
  radius: number;
  lowerRadius: number;
  upperRadius: number;
  /** Radians of auto-rotation per frame (skipped for reduced motion). */
  spin: number;
}

/** The copy of each tab, in tab order. */
export const TAB_META = [
  {
    id: "dome",
    label: "View dome",
    badge: "view-direction dome (3D) · where the audience looked",
    hint: "Each marker is a camera look-direction mapped onto a sphere — the blue line is forward, the ring is the horizon. Size and color scale with how often that direction was viewed.",
  },
  {
    id: "clicks",
    label: "Click rays",
    badge: "click rays (3D) · each click joined to the view it came from",
    hint: "Every click is a ray from the camera position (bright eye) to the exact surface point it hit — correlating what people clicked with where they were looking from.",
  },
  {
    id: "flow",
    label: "Flow Sankey",
    badge: "flow Sankey (3D) · gaze-direction → clicked-mesh links",
    hint: "Each ribbon links a gaze-direction bin (blue, on the dome) to a mesh that got clicked (amber) — thickness and color scale with how many clicks came from that viewpoint.",
  },
  {
    id: "world",
    label: "World heatmap",
    badge: "world heatmap (3D) · pointer-hit density on your scene",
    hint: "Every pointer hit is voxel-binned in world space and colored by density — the busiest cells glow hottest, exactly like the dashboard's World heatmap panel.",
  },
] as const;

/** Write a uniform-scale + translation matrix (Babylon's flat layout) at instance `i`. */
function writeInstance(out: Float32Array, i: number, s: V3, t: V3): void {
  const o = i * 16;
  out.fill(0, o, o + 16);
  out[o] = s[0];
  out[o + 5] = s[1];
  out[o + 10] = s[2];
  out[o + 12] = t[0];
  out[o + 13] = t[1];
  out[o + 14] = t[2];
  out[o + 15] = 1;
}

/** Thin-instance matrices for a unit box per proxy mesh AABB. */
export function proxyMatrices(): { count: number; matrices: Float32Array } {
  const matrices = new Float32Array(PROXY_MESHES.length * 16);
  PROXY_MESHES.forEach(({ aabb: a }, i) => {
    writeInstance(
      matrices,
      i,
      [Math.max(a[3] - a[0], 1e-3), Math.max(a[4] - a[1], 1e-3), Math.max(a[5] - a[2], 1e-3)],
      meshCenter(a),
    );
  });
  return { count: PROXY_MESHES.length, matrices };
}

/** Instanced, per-instance-colored markers. */
export interface Instances {
  count: number;
  matrices: Float32Array;
  /** RGBA per instance. */
  colors: Float32Array;
}

// --- View dome (CameraDome3D) ---------------------------------------------------

export interface DomeLayout {
  /** Unit-box markers on the unit sphere, sized and colored by count. */
  markers: Instances;
  domeDiameter: number;
  domeAlpha: number;
  horizon: V3[];
  horizonRgb: Rgb;
  forward: [V3, V3];
  forwardRgb: Rgb;
  view: TabView;
}

export function domeLayout(gridSize = 16): DomeLayout {
  const bins = makeDirectionBins(gridSize);
  const maxCount = bins.reduce((m, b) => Math.max(m, b.count), 1);
  const matrices = new Float32Array(bins.length * 16);
  const colors = new Float32Array(bins.length * 4);
  bins.forEach((b, i) => {
    const az = ((b.az + 0.5) / gridSize) * Math.PI * 2 - Math.PI;
    const el = ((b.el + 0.5) / gridSize) * Math.PI - Math.PI / 2;
    const ce = Math.cos(el);
    const t = b.count / maxCount;
    const s = 0.03 + 0.12 * t;
    writeInstance(matrices, i, [s, s, s], [ce * Math.cos(az), Math.sin(el), ce * Math.sin(az)]);
    colors.set([...heatRgb(t), 1], i * 4);
  });
  const horizon: V3[] = [];
  for (let i = 0; i <= 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    horizon.push([Math.cos(a), 0, Math.sin(a)]);
  }
  return {
    markers: { count: bins.length, matrices, colors },
    domeDiameter: 2,
    domeAlpha: 0.5,
    horizon,
    horizonRgb: [0.3, 0.36, 0.46],
    forward: [
      [0, 0, 0],
      [1.25, 0, 0],
    ],
    forwardRgb: [0.4, 0.7, 0.95],
    view: {
      target: [0, 0, 0],
      alpha: Math.PI / 3,
      beta: Math.PI / 2.4,
      radius: 3.6,
      lowerRadius: 1.6,
      upperRadius: 8,
      spin: 0.0012,
    },
  };
}

// --- Click rays (ClickRays3D) ----------------------------------------------------

export interface RaysLayout {
  segments: { a: V3; b: V3; rgba: Rgba }[];
  /** Translation-only matrices, one per distinct eye position. */
  eyes: { count: number; matrices: Float32Array };
  eyeDiameter: number;
  eyeRgb: Rgb;
  view: TabView;
}

export function raysLayout(): RaysLayout {
  const rays = makeRays();
  const maxCount = rays.reduce((m, r) => Math.max(m, r.count), 1);
  const eyeByKey = new Map<string, V3>();
  const sum: V3 = [0, 0, 0];
  const segments = rays.map((ray) => {
    const t = ray.count / maxCount;
    eyeByKey.set(ray.origin.join(","), ray.origin);
    for (let k = 0; k < 3; k++) sum[k]! += ray.origin[k]! + ray.hit[k]!;
    return { a: ray.origin, b: ray.hit, rgba: [...heatRgb(t), 0.35 + 0.65 * t] as Rgba };
  });
  const eyeList = [...eyeByKey.values()];
  const eyeMatrices = new Float32Array(eyeList.length * 16);
  eyeList.forEach((v, i) => writeInstance(eyeMatrices, i, [1, 1, 1], v));
  const n = rays.length * 2;
  const center: V3 = [sum[0] / n, sum[1] / n, sum[2] / n];
  let radius = 1;
  for (const ray of rays) {
    for (const p of [ray.origin, ray.hit]) {
      radius = Math.max(radius, Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]));
    }
  }
  return {
    segments,
    eyes: { count: eyeList.length, matrices: eyeMatrices },
    eyeDiameter: 0.12,
    eyeRgb: [0.9, 0.95, 1],
    view: {
      target: center,
      alpha: Math.PI / 4,
      beta: Math.PI / 3,
      radius: radius * 2.4,
      lowerRadius: radius * 1.1,
      upperRadius: radius * 5,
      spin: 0.0014,
    },
  };
}

// --- Flow Sankey (FlowSankey3D) ---------------------------------------------------

export interface FlowLayout {
  sources: V3[];
  sourceDiameter: number;
  sourceRgb: Rgb;
  targets: V3[];
  targetDiameter: number;
  targetRgb: Rgb;
  tubes: { path: V3[]; radius: number; rgb: Rgb; alpha: number }[];
  dome: { center: V3; diameter: number; alpha: number };
  view: TabView;
}

export function flowLayout(gridSize = 16): FlowLayout {
  const links = makeFlowLinks(gridSize);
  const maxCount = links.reduce((m, l) => Math.max(m, l.count), 1);
  const targetByMesh = new Map<string, V3>();
  for (const pm of PROXY_MESHES) targetByMesh.set(pm.name, meshCenter(pm.aabb));
  const center: V3 = [0, 0, 0];
  for (const p of targetByMesh.values()) for (let k = 0; k < 3; k++) center[k]! += p[k]!;
  for (let k = 0; k < 3; k++) center[k]! /= targetByMesh.size;
  let extent = 1.6;
  for (const p of targetByMesh.values()) {
    extent = Math.max(extent, Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]));
  }
  const sourceRadius = extent * 0.9 + 1;

  const sources: V3[] = [];
  const targets: V3[] = [];
  const srcSeen = new Set<string>();
  const tgtSeen = new Set<string>();
  const tubes: FlowLayout["tubes"] = [];
  for (const link of links) {
    const dst = targetByMesh.get(link.mesh);
    if (!dst) continue;
    const key = `${link.az}|${link.el}`;
    const az = ((link.az + 0.5) / gridSize) * Math.PI * 2 - Math.PI;
    const el = ((link.el + 0.5) / gridSize) * Math.PI - Math.PI / 2;
    const ce = Math.cos(el);
    const src: V3 = [
      center[0] + ce * Math.cos(az) * sourceRadius,
      center[1] + Math.sin(el) * sourceRadius,
      center[2] + ce * Math.sin(az) * sourceRadius,
    ];
    if (!srcSeen.has(key)) {
      srcSeen.add(key);
      sources.push(src);
    }
    if (!tgtSeen.has(link.mesh)) {
      tgtSeen.add(link.mesh);
      targets.push(dst);
    }
    const intensity = link.count / maxCount;
    const mid: V3 = [(src[0] + dst[0]) / 2, (src[1] + dst[1]) / 2, (src[2] + dst[2]) / 2];
    const from: V3 = [mid[0] - center[0], mid[1] - center[1], mid[2] - center[2]];
    const len = Math.hypot(...from);
    const nrm: V3 = len > 1e-6 ? [from[0] / len, from[1] / len, from[2] / len] : [0, 1, 0];
    const lift = 0.35 + intensity * 0.75;
    const ctrl: V3 = [
      mid[0] + nrm[0] * lift,
      mid[1] + nrm[1] * lift + 0.12,
      mid[2] + nrm[2] * lift,
    ];
    const path: V3[] = [];
    for (let i = 0; i <= 18; i++) {
      const t = i / 18;
      const u = 1 - t;
      path.push(
        [0, 1, 2].map((k) => u * u * src[k]! + 2 * u * t * ctrl[k]! + t * t * dst[k]!) as V3,
      );
    }
    tubes.push({
      path,
      radius: 0.012 + 0.04 * intensity,
      rgb: heatRgb(intensity),
      alpha: 0.35 + 0.65 * intensity,
    });
  }
  return {
    sources,
    sourceDiameter: 0.12,
    sourceRgb: [0.45, 0.75, 1],
    targets,
    targetDiameter: 0.2,
    targetRgb: [1, 0.82, 0.42],
    tubes,
    dome: { center, diameter: sourceRadius * 2, alpha: 0.35 },
    view: {
      target: center,
      alpha: Math.PI / 4,
      beta: Math.PI / 3,
      radius: sourceRadius * 2.7,
      lowerRadius: sourceRadius * 1.3,
      upperRadius: sourceRadius * 6,
      spin: 0.0012,
    },
  };
}

// --- World heatmap (WorldHeatmap3D) ------------------------------------------------

export interface WorldLayout {
  voxels: Instances;
  markerDiameter: number;
  view: TabView;
}

export function worldLayout(cellSize = 0.18): WorldLayout {
  const voxels = makeVoxels(cellSize);
  const maxCount = voxels.reduce((m, v) => Math.max(m, v.count), 1);
  const matrices = new Float32Array(voxels.length * 16);
  const colors = new Float32Array(voxels.length * 4);
  const center: V3 = [0, 0, 0];
  const pos = voxels.map((v): V3 => [
    (v.vx + 0.5) * cellSize,
    (v.vy + 0.5) * cellSize,
    (v.vz + 0.5) * cellSize,
  ]);
  voxels.forEach((v, i) => {
    const t = v.count / maxCount;
    const s = 0.35 + 0.65 * t;
    writeInstance(matrices, i, [s, s, s], pos[i]!);
    colors.set([...heatRgb(t), 1], i * 4);
    for (let k = 0; k < 3; k++) center[k]! += pos[i]![k]!;
  });
  for (let k = 0; k < 3; k++) center[k]! /= voxels.length;
  let radius = cellSize * 4;
  for (const p of pos) {
    radius = Math.max(radius, Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]));
  }
  return {
    voxels: { count: voxels.length, matrices, colors },
    markerDiameter: cellSize * 0.9,
    view: {
      target: center,
      alpha: Math.PI / 4,
      beta: Math.PI / 3,
      radius: radius * 2.6,
      lowerRadius: radius * 1.2,
      upperRadius: radius * 5,
      spin: 0.0012,
    },
  };
}
