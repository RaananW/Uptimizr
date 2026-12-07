import { describe, expect, it, vi } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { createBabylonReplayDriver } from "../drivers/babylon.js";
import { notifyHost, type ReplayCallbackOptions } from "../drivers/callbacks.js";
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

describe("notifyHost", () => {
  it.each([
    [
      "three",
      "right",
      (callbacks: ReplayCallbackOptions) =>
        createThreeReplayDriver({ scene: {}, camera: {} as never, ...callbacks }),
    ],
    [
      "Babylon",
      "left",
      (callbacks: ReplayCallbackOptions) =>
        createBabylonReplayDriver({ scene: {} as never, ...callbacks }),
    ],
  ] as const)("calls the positional callbacks exactly as the %s driver does", (_, side, create) => {
    const today = record();
    const driver = create(today.callbacks);
    for (const e of events) driver.apply(e);

    const shared = record();
    for (const e of events) notifyHost(shared.callbacks, e, side);
    expect(shared.calls).toEqual(today.calls);
    expect(shared.calls).toHaveLength(events.length - 1); // none for camera_gesture
  });

  it("hands onEvent the recorded event, of every type and in the canonical frame", () => {
    const onEvent = vi.fn();
    for (const e of events) notifyHost({ onEvent }, e, "right");
    expect(onEvent.mock.calls.map(([e]) => e)).toEqual(events);
    expect(onEvent.mock.calls[0]![0]).toBe(events[0]);
  });
});
