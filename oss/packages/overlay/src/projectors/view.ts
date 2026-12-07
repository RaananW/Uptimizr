import type { ScreenPoint } from "../types.js";

/** What an engine says about the view it rendered. */
export interface EngineView {
  /**
   * World-to-view matrix. Babylon.js (row vectors, stored by row) and three.js (column vectors,
   * stored by column) end up with the same 16 numbers in the same order.
   */
  view: ArrayLike<number>;
  /** View-to-clip matrix, stored the same way. */
  projection: ArrayLike<number>;
  /** `[left, top, width, height]` of the viewport as fractions of the canvas, from its top left. */
  viewport: readonly [number, number, number, number];
  /** The engine's world is right-handed, and its cameras look down −Z in view space. */
  rightHanded: boolean;
  /** Clip-space depth runs from 0 to 1 instead of from −1 to 1. */
  halfZRange: boolean;
}

/** The math shared by all projectors: remembers the last view, versions it and projects with it. */
export interface ViewTracker {
  update(next: EngineView): void;
  version(): number;
  project(point: readonly [number, number, number]): ScreenPoint | null;
}

export function createViewTracker(canvas: HTMLCanvasElement): ViewTracker {
  // Copies, because engines reuse their matrix objects: view, projection, viewport, the two flags.
  const last = new Float64Array(38);
  const clip = new Float64Array(16); // world to clip
  let ready = false;
  let version = 0;
  let width = canvas.clientWidth;
  let height = canvas.clientHeight;

  return {
    update(next) {
      let changed = !ready;
      const store = (i: number, value: number): void => {
        if (last[i] === value) return;
        last[i] = value;
        changed = true;
      };
      for (let i = 0; i < 16; i++) {
        store(i, next.view[i]!);
        store(16 + i, next.projection[i]!);
      }
      for (let i = 0; i < 4; i++) store(32 + i, next.viewport[i]!);
      store(36, next.rightHanded ? -1 : 1);
      store(37, next.halfZRange ? 0 : -1);
      if (!changed) return;

      ready = true;
      version++;
      for (let col = 0; col < 4; col++) {
        for (let row = 0; row < 4; row++) {
          let sum = 0;
          for (let k = 0; k < 4; k++) sum += last[16 + k * 4 + row]! * last[col * 4 + k]!;
          clip[col * 4 + row] = sum;
        }
      }
    },

    version() {
      // Read here and not in `project`, which runs for thousands of points per redraw.
      if (width !== canvas.clientWidth || height !== canvas.clientHeight) {
        width = canvas.clientWidth;
        height = canvas.clientHeight;
        version++;
      }
      return version;
    },

    project(point) {
      if (!ready) return null;
      const forward = last[36]!;
      const x = point[0];
      const y = point[1];
      // Canonical is left-handed; a right-handed world mirrors Z, like `fromCanonicalPosition` in
      // `@uptimizr/sdk-core`. It is repeated here so this hot path neither calls nor allocates.
      const z = point[2] * forward;

      const w = clip[3]! * x + clip[7]! * y + clip[11]! * z + clip[15]!;
      const cx = clip[0]! * x + clip[4]! * y + clip[8]! * z + clip[12]!;
      const cy = clip[1]! * x + clip[5]! * y + clip[9]! * z + clip[13]!;
      const cz = clip[2]! * x + clip[6]! * y + clip[10]! * z + clip[14]!;
      const inside =
        w > 0 && Math.abs(cx) <= w && Math.abs(cy) <= w && cz <= w && cz >= last[37]! * w;
      if (!inside) return null; // also when a number is NaN

      return {
        x: (last[32]! + (last[34]! * (1 + cx / w)) / 2) * width,
        y: (last[33]! + (last[35]! * (1 - cy / w)) / 2) * height,
        // Not `w`, which is always 1 for an orthographic camera.
        depth: (last[2]! * x + last[6]! * y + last[10]! * z + last[14]!) * forward,
      };
    },
  };
}
