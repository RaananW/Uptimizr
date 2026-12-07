import { describe, expect, it, vi } from "vitest";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import type { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture.js";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Mesh, TransformNode } from "@babylonjs/core";
import { createBabylonHeatmapDriver, showGazeDome, showGazeSkydome } from "../drivers/babylon.js";

function setup(): { scene: Scene; dispose: () => void } {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  return {
    scene,
    dispose: () => {
      scene.dispose();
      engine.dispose();
    },
  };
}

describe("createBabylonHeatmapDriver", () => {
  it("builds one thin-instanced box for the supplied voxels", () => {
    const { scene, dispose } = setup();
    const driver = createBabylonHeatmapDriver({ scene, name: "heat" });

    driver.render([
      { position: [0.5, 0.5, 0.5], scale: 0.9, color: [1, 0, 0, 1] },
      { position: [1.5, 0.5, 0.5], scale: 0.5, color: [0, 0, 1, 1] },
    ]);

    const mesh = scene.getMeshByName("heat") as Mesh | null;
    expect(mesh).not.toBeNull();
    expect(mesh!.thinInstanceCount).toBe(2);

    driver.dispose();
    dispose();
  });

  it("clears instances and disables the mesh on empty render", () => {
    const { scene, dispose } = setup();
    const driver = createBabylonHeatmapDriver({ scene, name: "heat" });

    driver.render([{ position: [0, 0, 0], scale: 1, color: [1, 1, 1, 1] }]);
    driver.render([]);

    const mesh = scene.getMeshByName("heat") as Mesh | null;
    expect(mesh!.thinInstanceCount).toBe(0);
    expect(mesh!.isEnabled()).toBe(false);

    driver.dispose();
    dispose();
  });

  it("toggles visibility without discarding built instances", () => {
    const { scene, dispose } = setup();
    const driver = createBabylonHeatmapDriver({ scene, name: "heat" });
    driver.render([{ position: [0, 0, 0], scale: 1, color: [1, 1, 1, 1] }]);

    const mesh = scene.getMeshByName("heat") as Mesh | null;
    driver.setVisible(false);
    expect(mesh!.isEnabled()).toBe(false);
    driver.setVisible(true);
    expect(mesh!.isEnabled()).toBe(true);
    expect(mesh!.thinInstanceCount).toBe(1);

    driver.dispose();
    dispose();
  });

  it("is still drawn when the mesh's own origin is out of view", () => {
    const { scene, dispose } = setup();
    const camera = new FreeCamera("cam", new Vector3(0, 0, 10), scene);
    camera.setTarget(new Vector3(0, 0, 20));
    const driver = createBabylonHeatmapDriver({ scene, name: "heat" });
    driver.render([{ position: [0, 0, 20], scale: 1, color: [1, 1, 1, 1] }]);
    scene.render();
    expect(scene.getActiveMeshes().data).toContain(scene.getMeshByName("heat"));
    dispose();
  });

  it("removes the mesh and material on dispose", () => {
    const { scene, dispose } = setup();
    const driver = createBabylonHeatmapDriver({ scene, name: "heat" });
    driver.render([{ position: [0, 0, 0], scale: 1, color: [1, 1, 1, 1] }]);
    driver.dispose();

    expect(scene.getMeshByName("heat")).toBeNull();
    dispose();
  });
});

describe("showGazeDome", () => {
  function gazeFetch() {
    return async () =>
      ({
        ok: true,
        status: 200,
        json: async () => [
          { azimuth_bin: 0, elevation_bin: 18, count: 10 },
          { azimuth_bin: 9, elevation_bin: 18, count: 4 },
        ],
      }) as unknown as Response;
  }

  it("fetches and renders a dome of markers into the scene", async () => {
    const { scene, dispose } = setup();
    const overlay = await showGazeDome({
      scene,
      endpoint: "https://c",
      apiKey: "k",
      name: "gaze",
      bins: 36,
      fetchImpl: gazeFetch() as unknown as typeof fetch,
    });

    const mesh = scene.getMeshByName("gaze") as Mesh | null;
    expect(mesh).not.toBeNull();
    expect(mesh!.thinInstanceCount).toBe(2);

    overlay.dispose();
    expect(scene.getMeshByName("gaze")).toBeNull();
    dispose();
  });

  it("parents the dome to a follower node that tracks the camera and disposes with the overlay", async () => {
    const { scene, dispose } = setup();
    const camera = new FreeCamera("cam", new Vector3(2, 3, 4), scene);

    const overlay = await showGazeDome({
      scene,
      endpoint: "https://c",
      apiKey: "k",
      name: "gaze",
      followCamera: camera,
      fetchImpl: gazeFetch() as unknown as typeof fetch,
    });

    const mesh = scene.getMeshByName("gaze") as Mesh | null;
    expect(mesh!.parent).not.toBeNull();
    const follower = mesh!.parent as TransformNode;

    // The before-render hook keeps the follower centered on the camera.
    camera.position.set(5, 6, 7);
    scene.onBeforeRenderObservable.notifyObservers(scene);
    expect(follower.position.asArray()).toEqual(camera.globalPosition.asArray());

    overlay.dispose();
    expect(follower.isDisposed()).toBe(true);
    expect(scene.getMeshByName("gaze")).toBeNull();
    dispose();
  });
});

// The collector's data is left-handed (ADR 0018); `mirror` gives a canonical point or
// direction in the host scene's own coordinates.
describe.each([
  { rightHanded: false, mirror: 1 },
  { rightHanded: true, mirror: -1 },
])("in a scene with useRightHandedSystem = $rightHanded", ({ rightHanded, mirror }) => {
  const GRID = 12;
  const BIN = { azimuth_bin: 4, elevation_bin: 8, count: 5 };
  const az = ((BIN.azimuth_bin + 0.5) / GRID) * 2 * Math.PI - Math.PI;
  const el = ((BIN.elevation_bin + 0.5) / GRID) * Math.PI - Math.PI / 2;
  const looked = new Vector3(
    Math.cos(el) * Math.cos(az),
    Math.sin(el),
    Math.cos(el) * Math.sin(az) * mirror,
  );
  const gaze = {
    endpoint: "https://c",
    apiKey: "k",
    name: "gaze",
    bins: GRID,
    fetchImpl: (async () => Response.json([BIN])) as typeof fetch,
  };

  function host() {
    const { scene, dispose } = setup();
    scene.useRightHandedSystem = rightHanded;
    return { scene, dispose };
  }
  const instancePosition = (scene: Scene, name: string) => {
    const mesh = scene.getMeshByName(name) as Mesh;
    return mesh.thinInstanceGetWorldMatrices()[0]!.getTranslation();
  };
  const expectClose = (a: Vector3, b: Vector3) => expect(Vector3.Distance(a, b)).toBeLessThan(1e-4);

  it("draws voxels where they were recorded", () => {
    const { scene, dispose } = host();
    const driver = createBabylonHeatmapDriver({ scene, name: "heat" });
    driver.render([{ position: [1, 2, 3], scale: 1, color: [1, 1, 1, 1] }]);
    expectClose(instancePosition(scene, "heat"), new Vector3(1, 2, 3 * mirror));
    dispose();
  });

  it("places dome markers in the direction people looked, around a center in scene coordinates", async () => {
    const { scene, dispose } = host();
    await showGazeDome({ scene, ...gaze, style: { radius: 2, center: [5, 6, 7] } });
    expectClose(instancePosition(scene, "gaze"), new Vector3(5, 6, 7).add(looked.scale(2)));
    dispose();
  });

  it("paints the skydome hottest in the direction people looked", async () => {
    const pixels = { data: new Uint8ClampedArray(0), width: 0, height: 0 };
    const context = {
      createImageData: (width: number, height: number) =>
        Object.assign(pixels, { data: new Uint8ClampedArray(width * height * 4), width, height }),
      putImageData: () => {},
    };
    const { scene, dispose } = host();
    vi.spyOn(scene.getEngine(), "createCanvas").mockReturnValue({
      getContext: () => context,
    } as never);
    const upload = vi.spyOn(scene.getEngine(), "updateDynamicTexture");
    const sky = await showGazeSkydome({ scene, ...gaze, radius: 1 });

    // Look up what each vertex of the dome shows, and compare the hottest with `looked`.
    const dome = scene.getMeshByName("gaze") as Mesh;
    const texture = (dome.material as StandardMaterial).emissiveTexture as DynamicTexture;
    const invertY = upload.mock.calls[0]![2];
    const positions = dome.getVerticesData("position")!;
    const uvs = dome.getVerticesData("uv")!;
    let hottest = -1;
    let direction = Vector3.Zero();
    for (let i = 0; i < positions.length / 3; i++) {
      const uv = Vector3.TransformCoordinates(
        new Vector3(uvs[i * 2]!, uvs[i * 2 + 1]!, 1),
        texture.getTextureMatrix(),
      );
      const row = Math.min(
        pixels.height - 1,
        Math.floor((invertY ? 1 - uv.y : uv.y) * pixels.height),
      );
      const column = Math.floor((uv.x - Math.floor(uv.x)) * pixels.width);
      const alpha = pixels.data[(row * pixels.width + column) * 4 + 3]!;
      if (alpha > hottest) {
        hottest = alpha;
        direction = Vector3.FromArray(positions, i * 3);
      }
    }
    expect(Vector3.Dot(direction, looked)).toBeGreaterThan(0.98);
    // Babylon adds the material's own emissive color to the texture's.
    expect((dome.material as StandardMaterial).emissiveColor.toLuminance()).toBe(0);
    sky.dispose();
    dispose();
  });
});
