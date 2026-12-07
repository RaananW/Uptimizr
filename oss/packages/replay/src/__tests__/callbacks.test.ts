import { describe, expect, it, vi } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { createBabylonReplayDriver } from "../drivers/babylon.js";
import { createBabylonLiteReplayDriver } from "../drivers/babylon-lite.js";
import type { ReplayCallbackOptions } from "../drivers/callbacks.js";
import { createPlayCanvasReplayDriver } from "../drivers/playcanvas.js";
import { createThreeReplayDriver } from "../drivers/three.js";

const at = (ts: number, type: string, fields = {}): AnyEvent =>
  ({ type, ts, projectId: "p", sessionId: "s", sdkVersion: "1", ...fields }) as never;

const pointer = { screen: [0.1, 0.2], hitPoint: [1, 2, 3], hitMesh: "door", button: 0 };
const events: AnyEvent[] = [
  at(1, "pointer_move", pointer),
  at(2, "pointer_click", pointer),
  at(3, "pointer_down", { screen: [0.1, 0.2] }),
  at(4, "pointer_up", { hitPoint: [1, 2, 3] }),
  at(5, "mesh_interaction", { mesh: "door", kind: "pick", point: [1, 2, 3] }),
  at(6, "mesh_interaction", { mesh: "door", kind: "hover" }),
  at(7, "node_transform", {
    nodeId: "n",
    childPath: "a/b",
    position: [1, 2, 3],
    rotation: [0.1, 0.2, 0.3, 0.9],
    scale: [1, 1, 2],
  }),
  at(8, "custom", { name: "buy", props: { n: 1 } }),
  at(9, "input_action", { action: "jump", code: "Space", pressed: true, source: "keyboard" }),
  at(10, "viewport_resize", { width: 10, height: 20, dpr: 2 }),
  at(11, "visibility_change", { state: "hidden" }),
  at(12, "focus_change", { focused: false }),
  at(13, "context_lost"),
  at(14, "context_restored"),
  at(15, "runtime_error", { kind: "error", message: "m", source: "a.js", lineno: 1, colno: 2 }),
  at(16, "camera_gesture", { kind: "orbit" }),
  at(17, "camera_sample", { position: [1, 2, 3], direction: [0, 0, 1] }),
];

/** Every positional callback, writing its arguments to one list. */
function record(): { calls: unknown[]; callbacks: Omit<ReplayCallbackOptions, "onEvent"> } {
  const calls: unknown[] = [];
  const to =
    (name: string) =>
    (...args: unknown[]): void =>
      void calls.push([name, ...args]);
  return {
    calls,
    callbacks: {
      onPointer: to("onPointer"),
      onMeshInteraction: to("onMeshInteraction"),
      onNodeTransform: to("onNodeTransform"),
      onCustom: to("onCustom"),
      onInputAction: to("onInputAction"),
      onLifecycle: to("onLifecycle"),
      onError: to("onError"),
    },
  };
}

describe("the drivers' callbacks", () => {
  const drivers = {
    three: (options: ReplayCallbackOptions) =>
      createThreeReplayDriver({ scene: {}, camera: undefined as never, ...options }),
    PlayCanvas: (options: ReplayCallbackOptions) =>
      createPlayCanvasReplayDriver({ camera: undefined as never, ...options }),
    Babylon: (options: ReplayCallbackOptions) =>
      createBabylonReplayDriver({ scene: {} as never, ...options }),
    "Babylon Lite": createBabylonLiteReplayDriver,
  };

  it.each([
    ["three", [1, 2, -3], [-0.1, -0.2, 0.3, 0.9]],
    ["PlayCanvas", [1, 2, -3], [-0.1, -0.2, 0.3, 0.9]],
    ["Babylon", [1, 2, 3], [0.1, 0.2, 0.3, 0.9]],
    ["Babylon Lite", [1, 2, 3], [0.1, 0.2, 0.3, 0.9]],
  ] as const)("calls the positional ones in the frame of %s", (engine, point, rotation) => {
    const { calls, callbacks } = record();
    const driver = drivers[engine](callbacks);
    for (const e of events) driver.apply(e);

    const child = { boneId: undefined, childPath: "a/b", position: point, rotation };
    const key = { action: "jump", code: "Space", button: undefined, pressed: true };
    const error = { kind: "error", message: "m", source: "a.js", lineno: 1, colno: 2 };
    expect(calls).toEqual([
      ["onPointer", [0.1, 0.2], point, "door", "pointer_move"],
      ["onPointer", [0.1, 0.2], point, "door", "pointer_click"],
      ["onPointer", [0.1, 0.2], undefined, undefined, "pointer_down"],
      ["onPointer", undefined, point, undefined, "pointer_up"],
      ["onMeshInteraction", "door", "pick", point],
      ["onMeshInteraction", "door", "hover", undefined],
      ["onNodeTransform", "n", { ...child, scale: [1, 1, 2] }, 7],
      ["onCustom", "buy", { n: 1 }, 8],
      ["onInputAction", { ...key, source: "keyboard" }, 9],
      ["onLifecycle", { type: "viewport_resize", width: 10, height: 20, dpr: 2 }, 10],
      ["onLifecycle", { type: "visibility_change", state: "hidden" }, 11],
      ["onLifecycle", { type: "focus_change", focused: false }, 12],
      ["onLifecycle", { type: "context_lost" }, 13],
      ["onLifecycle", { type: "context_restored" }, 14],
      ["onError", { ...error, stack: undefined }, 15],
    ]);
  });

  it.each(["three", "PlayCanvas", "Babylon", "Babylon Lite"] as const)(
    "hands onEvent of %s the recorded event, also without a camera",
    (engine) => {
      const onEvent = vi.fn();
      const driver = drivers[engine]({ onEvent });
      for (const e of events) driver.apply(e);
      expect(onEvent).toHaveBeenCalledTimes(events.length);
      events.forEach((e, i) => expect(onEvent.mock.calls[i]![0]).toBe(e));
    },
  );
});
