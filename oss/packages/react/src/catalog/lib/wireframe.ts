// Wireframe edges for an indexed triangle mesh, as plain line segments.
//
// Babylon core draws a wireframe by turning each triangle into three lines. WebGPU
// has no "line" polygon mode, so core's own WebGPU engine builds that line list from
// the index buffer and draws it with the line-list topology. Babylon Lite has no
// wireframe flag, so the Lite panels do the same thing here and draw the result as a
// line system.
//
// Two refinements over core's raw triangle edges:
// - Vertices that share a position are welded first, so a box whose faces carry
//   split normals still shares its edges, and every edge is drawn once.
// - By default the diagonal between two coplanar triangles is dropped, so a box
//   shows its 12 edges and a UV sphere its latitude/longitude grid. Pass
//   `keepCoplanarEdges` for core's exact triangle wireframe.
//
// Engine-free, so it is unit-tested and shared by every Lite panel.

/** Options for {@link wireframeSegments}. */
export interface WireframeOptions {
  /** Keep the edge between two coplanar triangles (core's triangle wireframe). Default `false`. */
  keepCoplanarEdges?: boolean;
}

/** Positions closer than this are welded into one vertex. */
const WELD_EPSILON = 1e-5;
/** Two faces whose unit normals' dot product is above this count as coplanar. */
const COPLANAR_DOT = 1 - 1e-4;

/**
 * The unique wireframe edges of an indexed triangle mesh.
 *
 * @param positions xyz per vertex.
 * @param indices three vertex indices per triangle.
 * @returns the segments flattened as `[x0, y0, z0, x1, y1, z1, …]`, six numbers per edge.
 */
export function wireframeSegments(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  options: WireframeOptions = {},
): Float32Array {
  const vertexCount = Math.floor(positions.length / 3);

  // Weld vertices that share a position (split normals/UVs duplicate them).
  const weld = new Uint32Array(vertexCount);
  const byPosition = new Map<string, number>();
  const q = (v: number) => Math.round(v / WELD_EPSILON);
  for (let v = 0; v < vertexCount; v++) {
    const key = `${q(positions[v * 3]!)},${q(positions[v * 3 + 1]!)},${q(positions[v * 3 + 2]!)}`;
    const existing = byPosition.get(key);
    if (existing === undefined) {
      byPosition.set(key, v);
      weld[v] = v;
    } else {
      weld[v] = existing;
    }
  }

  // Each edge (keyed by its welded endpoints) records the faces that share it.
  interface Edge {
    a: number;
    b: number;
    faces: number;
    nx: number;
    ny: number;
    nz: number;
    coplanar: boolean;
  }
  const edges = new Map<number, Edge>();
  const addEdge = (i: number, j: number, nx: number, ny: number, nz: number) => {
    const a = Math.min(i, j);
    const b = Math.max(i, j);
    if (a === b) return;
    const key = a * vertexCount + b;
    const edge = edges.get(key);
    if (!edge) {
      edges.set(key, { a, b, faces: 1, nx, ny, nz, coplanar: false });
      return;
    }
    edge.faces++;
    edge.coplanar = edge.faces === 2 && edge.nx * nx + edge.ny * ny + edge.nz * nz > COPLANAR_DOT;
  };

  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = weld[indices[t]!]!;
    const i1 = weld[indices[t + 1]!]!;
    const i2 = weld[indices[t + 2]!]!;
    // Unit face normal; a degenerate triangle contributes no edges.
    const ux = positions[i1 * 3]! - positions[i0 * 3]!;
    const uy = positions[i1 * 3 + 1]! - positions[i0 * 3 + 1]!;
    const uz = positions[i1 * 3 + 2]! - positions[i0 * 3 + 2]!;
    const vx = positions[i2 * 3]! - positions[i0 * 3]!;
    const vy = positions[i2 * 3 + 1]! - positions[i0 * 3 + 1]!;
    const vz = positions[i2 * 3 + 2]! - positions[i0 * 3 + 2]!;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len === 0) continue;
    addEdge(i0, i1, nx / len, ny / len, nz / len);
    addEdge(i1, i2, nx / len, ny / len, nz / len);
    addEdge(i2, i0, nx / len, ny / len, nz / len);
  }

  const keepCoplanar = options.keepCoplanarEdges ?? false;
  const out: number[] = [];
  for (const { a, b, coplanar } of edges.values()) {
    if (coplanar && !keepCoplanar) continue;
    out.push(
      positions[a * 3]!,
      positions[a * 3 + 1]!,
      positions[a * 3 + 2]!,
      positions[b * 3]!,
      positions[b * 3 + 1]!,
      positions[b * 3 + 2]!,
    );
  }
  return new Float32Array(out);
}
