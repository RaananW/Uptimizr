type Vec3 = readonly [number, number, number];

/** Points that were merged: their mean position and how many there are. */
interface Cluster {
  x: number;
  y: number;
  z: number;
  weight: number;
}

/** A set of weighted points that never holds more than a given number of them. */
export interface HeatPoints {
  add(point: Vec3): void;
  clear(): void;
  forEach(cb: (point: Vec3, weight: number) => void): void;
}

/**
 * The cell size that merging starts from, as a fraction of the points' extent. It grows until
 * enough points share a cell, so one stray hit on a distant skybox doesn't decide it.
 */
const FINEST = 2 ** -20;

/**
 * Keeps points apart until there are more than `limit`, then merges neighbors in a grid that is as
 * fine as it can be. The same points in the same order always give the same result, so a seek
 * rebuilds what was there.
 */
export function createHeatPoints(limit: number): HeatPoints {
  let cells = new Map<string, Cluster>();
  /** Edge length of a grid cell. 0: only points at the same position share one. */
  let cellSize = 0;

  function put({ x, y, z, weight }: Cluster): void {
    const key =
      cellSize === 0
        ? `${x},${y},${z}`
        : `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)},${Math.floor(z / cellSize)}`;
    const cell = cells.get(key);
    if (!cell) {
      cells.set(key, { x, y, z, weight });
      return;
    }
    cell.weight += weight;
    const share = weight / cell.weight;
    cell.x += (x - cell.x) * share;
    cell.y += (y - cell.y) * share;
    cell.z += (z - cell.z) * share;
  }

  function extent(): number {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const { x, y, z } of cells.values()) {
      [x, y, z].forEach((value, i) => {
        min[i] = Math.min(min[i]!, value);
        max[i] = Math.max(max[i]!, value);
      });
    }
    return Math.max(...max.map((value, i) => value - min[i]!));
  }

  /** Down to half the limit, so that it isn't needed again for the next point. */
  function merge(): void {
    while (cells.size > limit / 2) {
      cellSize = cellSize * Math.SQRT2 || extent() * FINEST || 1; // never 0, which would not merge
      const before = cells;
      cells = new Map();
      for (const cluster of before.values()) put(cluster);
    }
  }

  return {
    add([x, y, z]) {
      put({ x, y, z, weight: 1 });
      if (cells.size > limit) merge();
    },
    clear() {
      cells = new Map();
      cellSize = 0;
    },
    forEach(cb) {
      for (const { x, y, z, weight } of cells.values()) cb([x, y, z], weight);
    },
  };
}
