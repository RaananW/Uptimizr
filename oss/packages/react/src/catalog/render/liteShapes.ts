// Small Babylon Lite building blocks shared by the panels' Lite backends: vertex-
// colored line systems from model segments, unlit markers, and thin instances
// from model matrices. Only ever loaded through a backend's dynamic import.

import {
  addToScene,
  createLineSystem,
  createSphere,
  createStandardMaterial,
  flushThinInstances,
  setThinInstances,
  vec3,
} from "@babylonjs/lite";
import type { Color4, EngineContext, Mesh, SceneContext, Vec3 } from "@babylonjs/lite";

/** Line segments with an RGBA per endpoint (the shape the panel models produce). */
export interface SegmentData {
  count: number;
  /** `[x0, y0, z0, x1, y1, z1]` per segment. */
  points: Float32Array;
  /** `[r0, g0, b0, a0, r1, g1, b1, a1]` per segment. */
  colors: Float32Array;
}

/** Add a vertex-colored, alpha-blended line system to `scene` (none when empty). */
export function addSegments(
  engine: EngineContext,
  scene: SceneContext,
  name: string,
  segments: SegmentData,
): Mesh | null {
  if (segments.count === 0) return null;
  const { points: p, colors: c } = segments;
  const lines: Vec3[][] = [];
  const colors: Color4[][] = [];
  for (let i = 0; i < segments.count; i++) {
    const o = i * 6;
    const k = i * 8;
    lines.push([vec3(p[o]!, p[o + 1]!, p[o + 2]!), vec3(p[o + 3]!, p[o + 4]!, p[o + 5]!)]);
    colors.push([
      { r: c[k]!, g: c[k + 1]!, b: c[k + 2]!, a: c[k + 3]! },
      { r: c[k + 4]!, g: c[k + 5]!, b: c[k + 6]!, a: c[k + 7]! },
    ]);
  }
  const mesh = createLineSystem(engine, { name, lines, colors, useVertexAlpha: true });
  mesh.pickable = false;
  addToScene(scene, mesh);
  return mesh;
}

/** Add an unlit sphere of `diameter` in `rgb` to `scene`. */
export function addUnlitSphere(
  engine: EngineContext,
  scene: SceneContext,
  name: string,
  diameter: number,
  rgb: readonly [number, number, number],
  segments = 6,
): Mesh {
  const mesh = createSphere(engine, { diameter, segments });
  mesh.name = name;
  mesh.pickable = false;
  const mat = createStandardMaterial();
  // Unlit, Lite shades emissive × diffuse (core adds them), so a white diffuse
  // leaves exactly the emissive color.
  mat.disableLighting = true;
  mat.diffuseColor = [1, 1, 1];
  mat.specularColor = [0, 0, 0];
  mat.emissiveColor = [rgb[0], rgb[1], rgb[2]];
  mesh.material = mat;
  addToScene(scene, mesh);
  return mesh;
}

/** Upload `count` instance matrices to `mesh`. */
export function setInstances(mesh: Mesh, matrices: Float32Array, count: number): void {
  setThinInstances(mesh, matrices, count);
  flushThinInstances(mesh);
}
