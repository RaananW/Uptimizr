// @vitest-environment jsdom
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { createBabylonProjector } from "@uptimizr/overlay/babylon";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchScreenHeatmap,
  showScreenHeatmap,
  type ScreenHeatmapHandle,
  type ShowScreenHeatmapOptions,
} from "../screen.js";

const WIDTH = 800;
const HEIGHT = 400;
const collector = { endpoint: "https://collect.example.com", apiKey: "utk_test" };
const respond = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));
const queryOf = (fetchImpl: ReturnType<typeof respond>) => {
  const url = new URL(fetchImpl.mock.lastCall![0] as string);
  return { path: url.pathname, ...Object.fromEntries(url.searchParams) };
};
const ray = (hit: number[], count: number | string = 1) => ({
  cam_vx: 9,
  origin_x: 4.5,
  hit_vx: 0,
  hit_x: hit[0],
  hit_y: hit[1],
  hit_z: hit[2],
  mesh: "box",
  count,
});

describe("fetchScreenHeatmap", () => {
  const filters = { sceneId: "lobby", sessionId: "s1", source: "mouse", since: 100, until: 200 };
  const sent = { scene: "lobby", session: "s1", source: "mouse", since: "100", until: "200" };

  it("takes the hit points of the click rays", async () => {
    // ClickHouse may send counts as strings.
    const fetchImpl = respond([ray([1.25, 2, -3], "7"), ray([0, 0, 1])]);
    const data = await fetchScreenHeatmap({ ...collector, ...filters, cellSize: 0.1, fetchImpl });
    expect(queryOf(fetchImpl)).toEqual({
      path: "/api/v1/heatmaps/click-rays",
      ...sent,
      cellSize: "0.1",
      limit: "1000",
    });
    expect(fetchImpl.mock.lastCall![1]).toEqual({ headers: { "x-api-key": "utk_test" } });
    expect(data).toEqual({
      points: [
        { point: [1.25, 2, -3], count: 7 },
        { point: [0, 0, 1], count: 1 },
      ],
      truncated: false,
    });
  });

  it("says when the collector returned as many rays as it can", async () => {
    const fetchImpl = respond(Array.from({ length: 1000 }, (_, i) => ray([i, 0, 0])));
    expect((await fetchScreenHeatmap({ ...collector, fetchImpl })).truncated).toBe(true);
  });

  it("places pointer bins at their centers, and one past the edge in the last bin", async () => {
    const fetchImpl = respond([
      { gx: 0, gy: 2, count: "3" },
      { gx: 4, gy: 4, count: 1 },
    ]);
    const options = { ...collector, ...filters, kind: "pointer", bins: 4, fetchImpl } as const;
    expect(await fetchScreenHeatmap(options)).toEqual({
      points: [
        { point: [0.125, 0.625], count: 3 },
        { point: [0.875, 0.875], count: 1 },
      ],
    });
    expect(queryOf(fetchImpl)).toEqual({ path: "/api/v1/heatmaps/pointer", ...sent, bins: "4" });
  });
});

describe("showScreenHeatmap", () => {
  let engine: NullEngine;
  let scene: Scene;
  let camera: FreeCamera;
  let sceneCanvas: HTMLCanvasElement;
  type Image = { width: number; data: Uint8ClampedArray };
  /** The heat on the overlay. A radius of 12 gives cells of 2 px. */
  let heat: Image | undefined;
  const open: ScreenHeatmapHandle[] = [];

  beforeEach(() => {
    heat = undefined;
    let image: Image;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () =>
        ({
          save() {},
          restore() {},
          setTransform() {},
          clearRect: () => (heat = undefined),
          createImageData: (width: number, height: number) => ({
            width,
            data: new Uint8ClampedArray(width * height * 4),
          }),
          putImageData: (next: Image) => (image = next),
          drawImage: () => (heat = image),
        }) as never,
    );
    sceneCanvas = document.createElement("canvas");
    Object.defineProperty(sceneCanvas, "clientWidth", { value: WIDTH });
    Object.defineProperty(sceneCanvas, "clientHeight", { value: HEIGHT });
    document.body.append(sceneCanvas);

    engine = new NullEngine({
      renderWidth: WIDTH,
      renderHeight: HEIGHT,
      textureSize: 512,
      deterministicLockstep: false,
      lockstepMaxSteps: 1,
    });
    vi.spyOn(engine, "getRenderingCanvas").mockReturnValue(sceneCanvas);
    scene = new Scene(engine);
    camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
  });
  afterEach(() => {
    for (const heatmap of open.splice(0)) heatmap.dispose();
    engine.dispose();
    sceneCanvas.remove();
    vi.restoreAllMocks();
  });

  async function show(options: Partial<ShowScreenHeatmapOptions>) {
    const projector = createBabylonProjector({ scene });
    const dispose = vi.spyOn(projector, "dispose");
    const style = { radius: 12, colorRamp: (t: number) => [t, t, t] as const };
    const heatmap = await showScreenHeatmap({ ...collector, projector, style, ...options });
    open.push(heatmap);
    return { heatmap, projector, dispose };
  }
  const overlays = () => document.querySelectorAll("canvas[data-uptimizr-overlay]").length;

  /** The middle of the hottest spot, in CSS pixels, or `null` without heat. */
  function hottest(): [number, number] | null {
    scene.render();
    if (!heat) return null;
    const { data, width } = heat;
    const sum = { x: 0, y: 0, cells: 0 };
    for (let cell = 0; cell * 4 < data.length; cell++) {
      if (data[cell * 4] !== 255) continue;
      sum.x += (cell % width) * 2 + 1;
      sum.y += Math.floor(cell / width) * 2 + 1;
      sum.cells += 1;
    }
    return [sum.x / sum.cells, sum.y / sum.cells];
  }
  /** Where Babylon itself puts a point, as the cell around it. */
  function expected(x: number, y: number, z: number): [number, number] {
    const at = Vector3.Project(
      new Vector3(x, y, z),
      Matrix.Identity(),
      scene.getTransformMatrix(),
      camera.viewport.toGlobal(WIDTH, HEIGHT),
    );
    return [Math.floor(at.x / 2) * 2 + 1, Math.floor(at.y / 2) * 2 + 1];
  }

  it("draws clicks where they were, and keeps them there when the camera moves", async () => {
    await show({ fetchImpl: respond([ray([2, 1, 3], 5), ray([-4, 0, 3], 2)]) });
    const before = hottest();
    expect(before).toEqual(expected(2, 1, 3));
    camera.position.x = 3;
    expect(hottest()).not.toEqual(before);
    expect(hottest()).toEqual(expected(2, 1, 3));
  });

  it("draws pointer positions on the canvas, which the camera doesn't move", async () => {
    const fetchImpl = respond([{ gx: 1, gy: 1, count: 4 }]);
    await show({ kind: "pointer", bins: 4, fetchImpl });
    expect(hottest()).toEqual([300, 150]); // 3/8 of the width and of the height
    camera.position.x = 3;
    expect(hottest()).toEqual([300, 150]);
  });

  it("can be updated, cleared and hidden", async () => {
    const { heatmap } = await show({ fetchImpl: respond([ray([2, 1, 3])]) });
    heatmap.render({ points: [{ point: [0.25, 0.25], count: 1 }] });
    expect(hottest()).toEqual([200, 100]);
    heatmap.setVisible(false);
    const overlay = sceneCanvas.nextElementSibling as HTMLCanvasElement;
    expect(overlay.style.display).toBe("none");
    heatmap.setVisible(true);
    expect(overlay.style.display).toBe("");
    heatmap.clear();
    expect(hottest()).toBeNull();
  });

  it("warns on every render that is incomplete", async () => {
    const onWarning = vi.fn();
    const rays = Array.from({ length: 1000 }, () => ray([2, 1, 3]));
    const { heatmap } = await show({ fetchImpl: respond(rays), onWarning });
    expect(onWarning).toHaveBeenCalledTimes(1);
    expect(onWarning).toHaveBeenLastCalledWith(expect.stringContaining("1000 most frequent"));
    heatmap.render({ points: [] });
    expect(onWarning).toHaveBeenCalledTimes(1);
    heatmap.render({ points: [], truncated: true });
    expect(onWarning).toHaveBeenCalledTimes(2);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await show({ fetchImpl: respond(rays) });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("leaves nothing behind, and ignores data that arrives afterwards", async () => {
    const observers = scene.onAfterRenderObservable.observers.length;
    const onWarning = vi.fn();
    const { heatmap, dispose } = await show({ fetchImpl: respond([]), onWarning });
    expect(overlays()).toBe(1);
    heatmap.dispose();
    heatmap.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(overlays()).toBe(0);
    scene.render(); // Babylon removes observers later
    await vi.waitFor(() => expect(scene.onAfterRenderObservable.observers).toHaveLength(observers));
    heatmap.render({ points: [], truncated: true });
    expect(onWarning).not.toHaveBeenCalled();
  });

  it("disposes the projector when loading fails", async () => {
    const projector = createBabylonProjector({ scene });
    const dispose = vi.spyOn(projector, "dispose");
    const showing = showScreenHeatmap({ ...collector, projector, fetchImpl: respond({}, 403) });
    await expect(showing).rejects.toThrow("click heatmap fetch failed: 403");
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(overlays()).toBe(0);
  });
});
