import type { AppBase, MeshInstance } from "playcanvas";

// PlayCanvas' `PRIMITIVE_*` values, which are WebGL's own draw modes. Importing the constants would
// make this module need the engine at runtime.
const PRIMITIVE_TRIANGLES = 4;
const PRIMITIVE_TRISTRIP = 5;
const PRIMITIVE_TRIFAN = 6;

/** Triangles in one draw of `count` indices (or vertices). Lines and points have none. */
function trianglesIn(type: number, count: number): number {
  if (type === PRIMITIVE_TRIANGLES) return Math.floor(count / 3);
  if (type === PRIMITIVE_TRISTRIP || type === PRIMITIVE_TRIFAN) return Math.max(count - 2, 0);
  return 0;
}

function trianglesOf(instance: MeshInstance): number {
  // With draw commands the GPU reads the counts from a buffer, so the mesh doesn't say what was drawn.
  // Older engines keep them in `indirectData`.
  const { indirectData } = instance as { indirectData?: unknown };
  if (instance.drawCommands || indirectData) return 0;
  // A wireframe has an entry of its own, with lines.
  const primitive = instance.mesh?.primitive[instance.renderStyle];
  if (!primitive) return 0;
  // The app sets `instancingCount`, and nothing keeps it a whole or a positive number. The GPU draws
  // whole copies.
  const copies = instance.instancingData ? Math.max(Math.floor(instance.instancingCount), 0) : 1;
  return trianglesIn(primitive.type, primitive.count) * copies;
}

function countTriangles(app: AppBase): number {
  const counted = new Set<MeshInstance>();
  let triangles = 0;
  // `layerList` has a layer twice, for its opaque and its transparent part, and a mesh instance can be
  // in several layers.
  for (const layer of new Set(app.scene.layers.layerList)) {
    for (const instance of layer.meshInstances) {
      if (!instance.visibleThisFrame || counted.has(instance)) continue;
      counted.add(instance);
      triangles += trianglesOf(instance);
    }
  }
  return triangles;
}

/**
 * Triangles of the mesh instances PlayCanvas drew in its last frame: a positive integer, or `undefined`
 * when there is nothing to report. Each mesh instance counts once however many passes or cameras drew
 * it, and one that only a shadow map or a second camera shows counts too.
 *
 * The engine has a counter of its own, but only its debug and profiler builds ever fill it, and 2.23
 * replaced it. So this reads what every build of every 2.x engine keeps: the layers' mesh instances and
 * their `visibleThisFrame` flag, which stays set until the next frame begins. It's one pass over the
 * scene's mesh instances, and it only reads.
 *
 * The code uses the engine's own types, so a field that a new version drops fails our type check. An
 * app that installs such a version first just gets no count: this runs on a timer in that app, where an
 * error would also cost the rest of the sample.
 */
export function trianglesDrawn(app: AppBase): number | undefined {
  try {
    const triangles = countTriangles(app);
    // The schema takes an integer only, and the collector refuses the whole batch for anything else.
    return Number.isSafeInteger(triangles) && triangles > 0 ? triangles : undefined;
  } catch {
    return undefined;
  }
}
