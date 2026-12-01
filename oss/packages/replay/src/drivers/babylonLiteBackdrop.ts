/**
 * Babylon Lite **scene-backdrop** loader for replay — the
 * `@uptimizr/replay/babylon-lite` entry point's `loadSceneBackdrop`.
 *
 * The Lite counterpart of `./babylonBackdrop`. `@babylonjs/lite` stays an optional
 * peer dependency: the default loader imports it lazily, so the driver path never
 * pulls in Lite's glTF loader unless a backdrop is actually requested.
 */
import type { AssetContainer, Mesh, SceneContext } from "@babylonjs/lite";

/** Options for {@link loadSceneBackdrop}. */
export interface LoadBabylonLiteBackdropOptions {
  /**
   * Custom asset loader, e.g. to use a cache or a CDN-pinned Lite. Receives the
   * same `source`/`scene` and must resolve a Lite `AssetContainer` that is not yet
   * in the scene. Defaults to Lite's `loadGltf`, which reads `.glb` and
   * self-contained `.gltf` (it detects the format from the content, so a `File`
   * or `blob:` URL needs no extension hint).
   */
  load?: (source: string | Blob | ArrayBuffer, scene: SceneContext) => Promise<AssetContainer>;
}

/** A loaded Lite scene backdrop. Hold onto it to remove the backdrop later. */
export interface BabylonLiteSceneBackdrop {
  /** Top-level nodes the backdrop added to the scene. */
  rootNodes: AssetContainer["entities"];
  /** Every renderable mesh the backdrop added to the scene. */
  meshes: Mesh[];
  /** The underlying Lite asset container, for advanced host use. */
  container: AssetContainer;
  /** Remove every node this backdrop added and release its GPU resources. Idempotent. */
  dispose(): void;
}

/**
 * Load an arbitrary asset (e.g. a `.glb`) into a Babylon Lite `scene` as a replay
 * **backdrop**, then re-drive a captured session over it. `source` is a URL, a
 * `File`/`Blob` (so a drag-and-dropped model works directly) or the raw bytes.
 *
 * Only the asset's nodes are added. Unlike Lite's own `addToScene(scene, container)`,
 * the file's camera, clear colour and animations are left out, so a backdrop never
 * takes over the host's view. Replay never emits analytics (ADR 0006).
 *
 * @example
 * ```ts
 * import { createBabylonLiteReplayDriver, loadSceneBackdrop } from "@uptimizr/replay/babylon-lite";
 *
 * const backdrop = await loadSceneBackdrop(scene, "https://cdn.example.com/room.glb");
 * const driver = createBabylonLiteReplayDriver({ camera });
 * new ReplayPlayer(events, driver).play();
 * // later: backdrop.dispose();
 * ```
 */
export async function loadSceneBackdrop(
  scene: SceneContext,
  source: string | Blob | ArrayBuffer,
  options?: LoadBabylonLiteBackdropOptions,
): Promise<BabylonLiteSceneBackdrop> {
  const lite = await import("@babylonjs/lite");
  const container = await (options?.load ?? defaultLoader)(source, scene);
  for (const entity of container.entities) lite.addToScene(scene, entity);
  let disposed = false;
  return {
    rootNodes: container.entities,
    meshes: lite.getContainerMeshes(container),
    container,
    dispose() {
      if (disposed) return;
      disposed = true;
      // Removing the container removes each entity (disposing its meshes' GPU
      // claims) and touches the scene camera only if it were the file's.
      lite.removeFromScene(scene, container);
    },
  };
}

/** Lazily import Lite's glTF loader so the driver path stays lean. */
async function defaultLoader(
  source: string | Blob | ArrayBuffer,
  scene: SceneContext,
): Promise<AssetContainer> {
  const { loadGltf } = await import("@babylonjs/lite");
  return loadGltf(scene.surface.engine, source);
}
