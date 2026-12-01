// Wireframe meshes on Babylon Lite.
//
// Lite has no `material.wireframe`. Its line material is the same line-list topology
// core's WebGPU engine uses to draw a wireframe, so a wireframe here is a line system
// built from the geometry's triangle edges (see `../lib/wireframe`). Any Lite geometry
// source works: `createBoxData`, `createSphereData`, `createCylinderData`, or the
// positions and indices of a loaded mesh.

import { createLineSystem, vec3 } from "@babylonjs/lite";
import type { Color4, EngineContext, Mesh, Vec3 } from "@babylonjs/lite";

import { wireframeSegments, type WireframeOptions } from "../lib/wireframe";

/** Indexed triangle geometry (the shape of Lite's `create*Data` results). */
export interface WireframeGeometry {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
}

/** Options for {@link createWireframe}. */
export interface LiteWireframeOptions extends WireframeOptions {
  name?: string;
  /** Line color; an alpha below 1 blends, like a translucent core wireframe. */
  color: Color4;
  /** Draw one copy per thin instance (set the instance matrices on the returned mesh). */
  useThinInstances?: boolean;
}

/** Create a line-system mesh that draws `geometry` as a wireframe. */
export function createWireframe(
  engine: EngineContext,
  geometry: WireframeGeometry,
  options: LiteWireframeOptions,
): Mesh {
  const segments = wireframeSegments(geometry.positions, geometry.indices, options);
  const lines: Vec3[][] = [];
  for (let i = 0; i < segments.length; i += 6) {
    lines.push([
      vec3(segments[i]!, segments[i + 1]!, segments[i + 2]!),
      vec3(segments[i + 3]!, segments[i + 4]!, segments[i + 5]!),
    ]);
  }
  const mesh = createLineSystem(engine, {
    name: options.name,
    lines,
    color: options.color,
    useThinInstances: options.useThinInstances,
  });
  mesh.pickable = false;
  return mesh;
}
