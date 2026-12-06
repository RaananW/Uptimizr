import { describe, expect, it } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { eventKey } from "../eventKey.js";

function distinct(events: Record<string, unknown>[]): number {
  return new Set(events.map((e) => eventKey(e as unknown as AnyEvent))).size;
}

describe("eventKey", () => {
  it("tells apart the events one click emits in the same millisecond", () => {
    const ts = 1_000;
    const click = [
      { type: "pointer_down", ts, hitMesh: "wall" },
      { type: "pointer_up", ts, hitMesh: "wall" },
      { type: "pointer_click", ts, hitMesh: "wall" },
      { type: "mesh_interaction", ts, mesh: "wall", kind: "pick" },
      { type: "mesh_interaction", ts, mesh: "wall", kind: "hover" },
    ];
    expect(distinct(click)).toBe(click.length);
  });

  it("tells apart actors, children and bones sampled in the same millisecond", () => {
    const ts = 2_000;
    const samples = [
      { type: "node_transform", ts, nodeId: "npc" },
      { type: "node_transform", ts, nodeId: "npc", childPath: "arm" },
      { type: "node_transform", ts, nodeId: "npc", boneId: "hand" },
      { type: "node_transform", ts, nodeId: "door" },
    ];
    expect(distinct(samples)).toBe(samples.length);
  });

  it("tells apart two keys, two buttons, and a press from its release", () => {
    const ts = 3_000;
    const inputs = [
      { type: "input_action", ts, action: "move", code: "KeyW", pressed: true },
      { type: "input_action", ts, action: "move", code: "KeyD", pressed: true },
      { type: "input_action", ts, action: "move", code: "KeyD", pressed: false },
      { type: "input_action", ts, action: "jump", code: "KeyD", pressed: false },
      { type: "pointer_down", ts, button: 0 },
      { type: "pointer_down", ts, button: 2 },
    ];
    expect(distinct(inputs)).toBe(inputs.length);
  });

  it("matches the same event delivered twice", () => {
    const streamed = { type: "pointer_click", ts: 4_000, hitMesh: "box", screen: [0.5, 0.5] };
    const loaded = { ...streamed, visitorId: "v" };
    expect(distinct([streamed, loaded])).toBe(1);
  });
});
