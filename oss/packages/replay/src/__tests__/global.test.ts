// @vitest-environment jsdom
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import type { AnyEvent } from "@uptimizr/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replayInScene, type ReplayInSceneOptions } from "../global.js";
import type { ReplaySession } from "../session.js";
import { event as ended, EVENTS, FakeCollector, refuse, SESSION, TAIL } from "./fakeCollector.js";

type Vec3 = [number, number, number];

const EYE: Vec3 = [3, 4, -10];

/** An event `at` ms into the session. */
const event = (at: number, type: string, fields = {}): AnyEvent =>
  ({ ...ended(1_000 + at), position: undefined, direction: undefined, type, ...fields }) as never;
const view = (at: number, position: Vec3 = EYE): AnyEvent =>
  event(at, "camera_sample", { position, direction: [0, 0, 1], target: [0, 0, 0] });

const tick = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

let cleanups: (() => void)[] = [];
let collector: FakeCollector;
const inConsole = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

beforeEach(() => {
  vi.useFakeTimers();
  collector = new FakeCollector();
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(inConsole[level].mockReset());
  }
});
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup() {
  const engine = new NullEngine();
  const canvas = document.createElement("canvas");
  vi.spyOn(engine, "getRenderingCanvas").mockReturnValue(canvas);
  const scene = new Scene(engine);
  const camera = new ArcRotateCamera("orbit", 1, 1.2, 10, new Vector3(1, 2, 3), scene);
  camera.attachControl(true);
  scene.render();
  cleanups.push(() => engine.dispose());

  const replay = async (options: Partial<ReplayInSceneOptions> = {}): Promise<ReplaySession> => {
    const session = await replayInScene({
      scene,
      endpoint: "https://collector.test",
      apiKey: "key",
      sessionId: SESSION,
      fetchImpl: collector.fetch,
      ...options,
    } as ReplayInSceneOptions);
    cleanups.push(() => session.dispose());
    return session;
  };
  return { scene, camera, replay, userMoves: () => camera.inputs.attachedToElement };
}

/** An asset that records what happens to it. */
function makeAsset() {
  const log: string[] = [];
  return {
    log,
    container: {
      meshes: [{}],
      addAllToScene: () => log.push("added"),
      removeAllFromScene: () => log.push("removed"),
    },
  };
}

describe("a recorded session", () => {
  it("plays it, and calls every callback with what it always got", async () => {
    const { camera, replay } = setup();
    const crash = { kind: "error", message: "boom" };
    collector.stored = [
      view(0),
      event(100, "pointer_click", { screen: [0.5, 0.5], hitPoint: [1, 2, 3], button: 0 }),
      event(200, "mesh_interaction", { mesh: "door", kind: "pick", point: [1, 2, 3] }),
      event(300, "custom", { name: "won" }),
      event(400, "focus_change", { focused: true }),
      event(500, "runtime_error", crash),
      view(1000, [0, 5, 5]),
    ];
    const calls = {
      onPointer: vi.fn(),
      onMeshInteraction: vi.fn(),
      onCustom: vi.fn(),
      onLifecycle: vi.fn(),
      onError: vi.fn(),
      onEvent: vi.fn(),
      onProgress: vi.fn(),
      onComplete: vi.fn(),
    };
    const session = await replay({ ...calls, speed: 2 });
    expect(collector.requests).toMatchObject([{ path: EVENTS, headers: { "x-api-key": "key" } }]);
    expect(session).toMatchObject({ isPlaying: true, durationMs: 1000, speed: 2 });
    await tick(20);
    expect(camera.position.asArray()).toEqual(EYE.map((v) => expect.closeTo(v, 4)));
    expect(calls.onProgress).toHaveBeenCalledWith(expect.any(Number), 1000);
    expect(calls.onComplete).not.toHaveBeenCalled();

    await tick(520);
    expect(calls.onPointer).toHaveBeenCalledWith([0.5, 0.5], [1, 2, 3], undefined, "pointer_click");
    expect(calls.onMeshInteraction).toHaveBeenCalledWith("door", "pick", [1, 2, 3]);
    expect(calls.onCustom).toHaveBeenCalledWith("won", undefined, 1300);
    expect(calls.onLifecycle).toHaveBeenCalledWith({ type: "focus_change", focused: true }, 1400);
    expect(calls.onError.mock.calls).toEqual([[expect.objectContaining(crash), 1500]]);
    expect(calls.onEvent).toHaveBeenCalledTimes(7);
    expect(calls.onProgress).toHaveBeenLastCalledWith(1000, 1000);
    expect(calls.onComplete).toHaveBeenCalledOnce();
    expect(inConsole.warn).not.toHaveBeenCalled();
  });

  it("holds the camera only while it plays, and leaves the view where playback did", async () => {
    const { camera, replay, userMoves } = setup();
    const rotation = vi.fn();
    camera.useAutoRotationBehavior = true;
    vi.spyOn(camera.autoRotationBehavior!, "attach").mockImplementation(rotation);
    collector.stored = [view(0), view(1000, [0, 5, 5]), view(2000)];
    const before = { alpha: camera.alpha, beta: camera.beta, radius: camera.radius };
    const session = await replay();
    expect(userMoves()).toBe(false);
    await tick(1100);

    session.pause();
    expect(userMoves()).toBe(true);
    expect(rotation).toHaveBeenCalledOnce();
    expect(camera.position.y).toBeCloseTo(5);
    camera.alpha += 1; // the user looks around
    session.play();
    expect(userMoves()).toBe(false);

    await tick(1000);
    expect(session.isPlaying).toBe(false);
    expect(userMoves()).toBe(true);
    expect(camera.position.asArray()).toEqual(EYE.map((v) => expect.closeTo(v, 4)));

    session.seek(1000);
    expect(camera.position.y).toBeCloseTo(5);
    expect(userMoves()).toBe(true);
    session.play();
    expect(userMoves()).toBe(false);
    session.stop();
    expect(userMoves()).toBe(true);
    expect(rotation).toHaveBeenCalledTimes(3);

    session.dispose();
    expect(camera).toMatchObject(before);
    expect(userMoves()).toBe(true);
    expect(rotation).toHaveBeenCalledTimes(4);
    session.play();
    expect(userMoves()).toBe(true);
  });

  it("keeps what the host did to its camera since the end", async () => {
    const { camera, replay, userMoves } = setup();
    collector.stored = [view(0)];
    const session = await replay();
    await tick(20);
    camera.detachControl();
    session.dispose();
    expect(userMoves()).toBe(false);
    expect(camera.radius).toBe(10);
  });

  it("can play again from onComplete", async () => {
    const { replay, userMoves } = setup();
    collector.stored = [view(0), view(100)];
    const onComplete = vi.fn(() => {
      if (onComplete.mock.calls.length === 1) session.play();
    });
    const session = await replay({ onComplete });
    await tick(150);
    expect(onComplete).toHaveBeenCalledOnce();
    expect(userMoves()).toBe(false);
    await tick(150);
    expect(onComplete).toHaveBeenCalledTimes(2);
    expect(userMoves()).toBe(true);
  });
});

describe("the console", () => {
  it("explains a session that can't be read, and leaves the page usable", async () => {
    const { replay, userMoves } = setup();
    const { container, log } = makeAsset();
    collector.answer[EVENTS] = () => refuse(403, "retention_off");
    const options = { backdropUrl: "room.glb", loadBackdrop: async () => container };
    await expect(replay(options)).rejects.toMatchObject({ reason: "retention_off" });
    expect(inConsole.error.mock.calls).toEqual([
      [expect.stringContaining("failed to fetch session events"), expect.any(Error)],
    ]);
    expect(userMoves()).toBe(true);
    expect(log).toEqual([]);
  });

  it("warns about an empty session and about skipped events", async () => {
    const { replay, userMoves } = setup();
    const onComplete = vi.fn();
    collector.stored = [{ type: "nonsense" } as never];
    const session = await replay({ onComplete });
    expect(inConsole.warn.mock.calls.flat()).toEqual([
      expect.stringContaining("skipped 1 malformed"),
      expect.stringContaining("no events"),
    ]);
    expect(session.isPlaying).toBe(false);
    expect(userMoves()).toBe(true);
    await tick(100);
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("logs each step with debug, and nothing without", async () => {
    const { replay } = setup();
    collector.stored = [view(0), event(500, "custom", { name: "x" })];
    await replay();
    await tick(600);
    expect(inConsole.info).not.toHaveBeenCalled();

    await replay({ debug: true });
    await tick(600);
    expect(inConsole.info.mock.calls.map((args) => args[1])).toEqual([
      `fetching session "${SESSION}" from https://collector.test`,
      "loaded 2 events (1 camera_sample), duration 500ms — playing at 1x",
      "playback complete",
    ]);
  });
});

describe("the backdrop", () => {
  it("is loaded after the session and before playback, and removed by dispose()", async () => {
    const { scene, replay } = setup();
    const { container, log } = makeAsset();
    collector.stored = [view(0)];
    vi.stubGlobal("BABYLON", {
      async LoadAssetContainerAsync(...args: unknown[]) {
        expect(args).toEqual(["blob:1", scene, { pluginExtension: ".glb" }]);
        log.push(`${collector.count(EVENTS)} fetched`);
        await new Promise((resolve) => setTimeout(resolve, 5000));
        return container;
      },
    });
    const loading = replay({
      backdropUrl: "blob:1",
      backdropPluginExtension: ".glb",
      onEvent: () => log.push("event"),
      onComplete: () => log.push("complete"),
    });
    await tick(5100);
    const session = await loading;
    expect(log).toEqual(["1 fetched", "added", "event", "complete"]);
    session.dispose();
    session.dispose();
    expect(log.slice(4)).toEqual(["removed"]);
  });

  it("doesn't stop the replay when it can't be loaded", async () => {
    const { replay } = setup();
    collector.stored = [view(0)];
    expect((await replay({ backdropUrl: "room.glb" })).isPlaying).toBe(true);
    expect(inConsole.warn).toHaveBeenLastCalledWith(expect.stringContaining("no Babylon loader"));
    const loadBackdrop = () => Promise.reject(new Error("404"));
    expect((await replay({ backdropUrl: "room.glb", loadBackdrop })).isPlaying).toBe(true);
    expect(inConsole.warn.mock.lastCall![0]).toContain('failed to load backdrop "room.glb"');
  });

  it.each([
    ["while it loads", 50],
    ["later", 500],
  ])("is removed when the signal aborts %s", async (_, at) => {
    const { replay, userMoves } = setup();
    const { container, log } = makeAsset();
    collector.stored = [view(0), view(9000)];
    const abort = new AbortController();
    const loadBackdrop = async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return container;
    };
    const loading = replay({ backdropUrl: "room.glb", loadBackdrop, signal: abort.signal });
    const outcome = loading.then(
      () => "played",
      () => "rejected",
    );
    await tick(at);
    expect(userMoves()).toBe(false);
    abort.abort();
    expect(await outcome).toBe(at < 100 ? "rejected" : "played");
    expect(userMoves()).toBe(true);
    await tick(200);
    expect(log).toEqual(["added", "removed"]);
    expect(inConsole.error).not.toHaveBeenCalled();
  });
});

describe("a live session", () => {
  it("follows it with a token, and gives the camera back when it ends", async () => {
    const { camera, replay, userMoves } = setup();
    collector.ingest([view(0)]);
    const onStatus = vi.fn();
    const onComplete = vi.fn();
    const session = await replay({
      apiKey: undefined,
      getToken: async () => "token",
      live: "auto",
      liveDelayMs: 100,
      onStatus,
      onComplete,
    } as never);
    expect(session).toMatchObject({ mode: "follow", canFollow: true });
    await tick(200);
    expect(collector.requests.every((r) => r.headers.authorization === "Bearer token")).toBe(true);
    expect(session.status).toBe("open");

    collector.ingest([view(1000, [0, 5, 5])]);
    await tick(1100);
    expect(camera.position.y).toBeCloseTo(5);
    session.pause();
    expect(userMoves()).toBe(true);
    session.goLive();
    expect(userMoves()).toBe(false);

    collector.ingest([ended(2100, "session_end")]);
    await tick(5000);
    expect(onStatus.mock.calls.flat()).toEqual(["connecting", "open", "ended"]);
    expect(onComplete).toHaveBeenCalledOnce();
    expect(userMoves()).toBe(true);
  });

  it("reports the end of a session that is over before playback starts", async () => {
    const { replay, userMoves } = setup();
    collector.stored = [view(0), ended(1000, "session_end")];
    const onProgress = vi.fn();
    const onComplete = vi.fn(() => session.dispose());
    const session = await replay({ live: true, liveDelayMs: 0, onProgress, onComplete });
    await tick(100);
    expect(onProgress).toHaveBeenLastCalledWith(0, 0);
    expect(onComplete).toHaveBeenCalledOnce();
    expect(userMoves()).toBe(true);
  });

  it("says why it can't be followed any more, and not in onError", async () => {
    const { replay, userMoves } = setup();
    collector.ingest([view(0)]);
    collector.answer[TAIL] = () => refuse(403, "token_scope");
    const onStatus = vi.fn();
    const onError = vi.fn();
    const onComplete = vi.fn();
    await replay({ live: true, liveDelayMs: 100, onStatus, onError, onComplete });
    await tick(200);
    expect(inConsole.error.mock.calls).toEqual([
      [expect.stringContaining("can't follow"), expect.objectContaining({ reason: "token_scope" })],
    ]);
    expect(onStatus.mock.lastCall).toEqual(["idle"]);
    expect(onError).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledOnce();
    expect(userMoves()).toBe(true);
  });

  it("doesn't start to follow after dispose()", async () => {
    const { replay } = setup();
    collector.ingest([view(0)]);
    (await replay({ live: true })).dispose();
    await tick(100);
    expect(collector.count(TAIL)).toBe(0);
  });
});
