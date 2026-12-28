import type * as Babylon from "@babylonjs/core";
import { expect, test, type Page } from "@playwright/test";
import type * as PlayCanvas from "playcanvas";
import type * as Three from "three";

import type * as BabylonConnector from "@uptimizr/babylon";
import type * as PlayCanvasConnector from "@uptimizr/playcanvas";
import type * as SdkCore from "@uptimizr/sdk-core";
import type * as ThreeConnector from "@uptimizr/three";

import { COLLECTOR_URL, DELIVERY_API_KEY, DELIVERY_PROJECT_ID } from "./constants.js";
import { readSessionEvents, type CapturedEvent } from "./helpers/capture.js";

/**
 * A pick can run the app's own code: a custom `raycast` or gaze probe, or a predicate.
 * When that throws, the event must still arrive, without a hit, and the exception must not
 * reach the page. The playground's scenes have no option for a broken raycast, so each
 * engine gets a small scene on a script-free page of the playground's origin.
 */
interface TestWindow {
  client: SdkCore.UptimizrClient;
  /** Pointer events that reached the app's own handler, which is added after the connector's. */
  appEvents: number;
}

const SIZE = 400;

/** Load `engine` with picks that throw, and start capturing. Resolves with the session ID. */
async function start(page: Page, engine: "three" | "playcanvas" | "babylon"): Promise<string> {
  await page.goto("/package.json");
  return page.evaluate(
    async ([engine, endpoint, projectId, size]) => {
      const load = <T>(name: string) => import(/* @vite-ignore */ `/@id/${name}`) as Promise<T>;
      const canvas = document.createElement("canvas");
      canvas.style.cssText = `position:fixed;left:0;top:0;width:${size}px;height:${size}px`;
      canvas.width = canvas.height = size;
      document.body.replaceChildren(canvas);
      const w = window as unknown as TestWindow;
      w.appEvents = 0;
      const countAppEvent = () => {
        w.appEvents++;
      };
      const throwing = () => {
        throw new Error("the app's raycast failed");
      };
      const capture = { perf: false, gaze: true };

      let collector: SdkCore.Collector;
      let listen = () => canvas.addEventListener("click", countAppEvent);
      if (engine === "three") {
        const THREE = await load<typeof Three>("three");
        const { threeCollector } = await load<typeof ThreeConnector>("@uptimizr/three");
        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
        const renderer = new THREE.WebGLRenderer({ canvas });
        renderer.setAnimationLoop(() => renderer.render(scene, camera));
        const gaze = { probe: throwing };
        collector = threeCollector({ scene, camera, renderer, capture, raycast: throwing, gaze });
      } else if (engine === "playcanvas") {
        const pc = await load<typeof PlayCanvas>("playcanvas");
        const { playcanvasCollector } =
          await load<typeof PlayCanvasConnector>("@uptimizr/playcanvas");
        const app = new pc.Application(canvas);
        const camera = new pc.Entity("camera");
        camera.addComponent("camera", { fov: 60 });
        app.root.addChild(camera);
        app.start();
        const gaze = { probe: throwing };
        collector = playcanvasCollector({ app, camera, capture, raycast: throwing, gaze });
      } else {
        // Only modules the playground imports itself: Vite reloads the page for a new one.
        const core = (path: string) => load<typeof Babylon>(`@babylonjs/core/${path}.js`);
        const { Engine } = await core("Engines/engine");
        const { Scene } = await core("scene");
        const { UniversalCamera } = await core("Cameras/universalCamera");
        const { Vector3 } = await core("Maths/math.vector");
        const { CreateGround } = await core("Meshes/Builders/groundBuilder");
        const { PointerEventTypes } = await core("Events/pointerEvents");
        await core("Materials/standardMaterial"); // for the ground
        await core("Culling/ray"); // installs `scene.pick`
        const { babylonCollector } = await load<typeof BabylonConnector>("@uptimizr/babylon");
        const babylonEngine = new Engine(canvas);
        const scene = new Scene(babylonEngine);
        const camera = new UniversalCamera("camera", new Vector3(0, 5, -5), scene);
        camera.setTarget(Vector3.Zero());
        CreateGround("ground", { width: 100, height: 100 }, scene);
        babylonEngine.runRenderLoop(() => scene.render());
        await scene.whenReadyAsync();
        // Babylon calls this one itself for clicks, so only moves are the connector's own.
        scene.pointerDownPredicate = throwing;
        listen = () => {
          scene.onPointerObservable.add(countAppEvent, PointerEventTypes.POINTERMOVE);
        };
        collector = babylonCollector({ scene, capture, gaze: { predicate: throwing } });
      }

      const { UptimizrClient } = await load<typeof SdkCore>("@uptimizr/sdk-core");
      w.client = new UptimizrClient({ projectId, endpoint, flushIntervalMs: 0 });
      w.client.use(collector);
      w.client.start();
      listen();
      return w.client.sessionId;
    },
    [engine, COLLECTOR_URL, DELIVERY_PROJECT_ID, SIZE] as const,
  );
}

for (const engine of ["three", "playcanvas", "babylon"] as const) {
  test(`${engine}: events are stored without a hit when the app's raycast throws`, async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    const warnings: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.text().includes("[uptimizr] a pick failed")) warnings.push(message.text());
    });
    const sessionId = await start(page, engine);

    const isBabylon = engine === "babylon";
    for (const x of [100, 200, 300]) {
      await page.mouse.move(x, SIZE / 2);
      if (!isBabylon) await page.mouse.click(x, SIZE / 2);
      await page.waitForTimeout(300); // moves are captured at most every 250 ms
    }
    expect(await page.evaluate(() => (window as unknown as TestWindow).appEvents)).toBe(3);
    await page.evaluate(() => (window as unknown as TestWindow).client.stop());

    let events: CapturedEvent[] = [];
    await expect
      .poll(async () => {
        events = await readSessionEvents(request, sessionId, DELIVERY_API_KEY);
        return events.some((event) => event.type === "session_end");
      })
      .toBe(true);

    const expected = isBabylon ? ["pointer_move"] : ["pointer_move", "pointer_click"];
    for (const type of expected) {
      const sent = events.filter((event) => event.type === type);
      expect(sent, type).toMatchObject([
        { screen: [0.25, 0.5] },
        { screen: [0.5, 0.5] },
        { screen: [0.75, 0.5] },
      ]);
    }
    expect(events.filter((event) => event.type === "camera_sample").length).toBeGreaterThan(0);
    for (const event of events) expect(event).not.toHaveProperty("hitPoint");

    // One warning for the whole session, with the app's error, and nothing uncaught.
    expect(warnings).toEqual([expect.stringContaining("the app's raycast failed")]);
    expect(errors).toEqual([]);
  });
}
