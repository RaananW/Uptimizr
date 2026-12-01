import { beforeEach, describe, expect, it, vi } from "vitest";

const lite = vi.hoisted(() => ({
  addToScene: vi.fn(),
  removeFromScene: vi.fn(),
  getContainerMeshes: vi.fn((c: { entities: unknown[] }) => c.entities),
  loadGltf: vi.fn(),
}));
vi.mock("@babylonjs/lite", () => lite);

import { loadSceneBackdrop } from "../drivers/babylonLiteBackdrop.js";

/** A fake Lite `AssetContainer` with a file camera and clear colour of its own. */
function fakeContainer() {
  return {
    entities: [{ name: "Root" }, { name: "Light" }],
    camera: { fov: 1 },
    clearColor: { r: 1, g: 0, b: 0, a: 1 },
  };
}

describe("loadSceneBackdrop (Babylon Lite)", () => {
  beforeEach(() => {
    for (const fn of Object.values(lite)) fn.mockClear();
  });

  it("adds only the asset's nodes, never its camera or clear colour", async () => {
    const container = fakeContainer();
    const scene = { clearColor: { r: 0, g: 0, b: 0, a: 1 }, camera: null };
    const load = vi.fn(async () => container as never);

    const backdrop = await loadSceneBackdrop(scene as never, "https://cdn.example.com/room.glb", {
      load,
    });

    expect(load).toHaveBeenCalledWith("https://cdn.example.com/room.glb", scene);
    expect(lite.addToScene.mock.calls).toEqual([
      [scene, container.entities[0]],
      [scene, container.entities[1]],
    ]);
    expect(scene.camera).toBeNull();
    expect(scene.clearColor.r).toBe(0);
    expect(backdrop.rootNodes).toBe(container.entities);
    expect(backdrop.meshes).toHaveLength(2);
    expect(backdrop.container).toBe(container);
  });

  it("defaults to Lite's glTF loader on the scene's engine", async () => {
    const container = fakeContainer();
    lite.loadGltf.mockResolvedValueOnce(container);
    const engine = { id: "engine" };
    const file = new Blob(["glb"]);

    await loadSceneBackdrop({ surface: { engine } } as never, file);

    expect(lite.loadGltf).toHaveBeenCalledWith(engine, file);
  });

  it("dispose() removes the container once", async () => {
    const container = fakeContainer();
    const scene = {};
    const backdrop = await loadSceneBackdrop(scene as never, "x.glb", {
      load: async () => container as never,
    });

    backdrop.dispose();
    backdrop.dispose();

    expect(lite.removeFromScene).toHaveBeenCalledTimes(1);
    expect(lite.removeFromScene).toHaveBeenCalledWith(scene, container);
  });
});
