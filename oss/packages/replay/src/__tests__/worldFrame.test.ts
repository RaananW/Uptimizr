import { describe, expect, it } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { createFrameReader } from "../worldFrame.js";

const event = (type: string, fields: object = {}): AnyEvent =>
  ({ type, ts: 1, projectId: "p", sessionId: "s", sdkVersion: "1", ...fields }) as never;
const started = (connector?: object): AnyEvent => event("session_start", { connector });
const right = { name: "babylon", coordinateSystem: { handedness: "right" } };
const click = event("pointer_click", { hitPoint: [1, 2, 3], screen: [0.1, 0.2] });

describe("createFrameReader", () => {
  it("converts every world-space field of an unmarked right-handed Babylon.js session", () => {
    const read = createFrameReader();
    read(started(right));
    expect(
      [
        event("node_transform", { position: [1, 2, 3], rotation: [0.1, 0.2, 0.3, 0.9] }),
        event("mesh_visibility", { bounds: [0, 0, 1, 1, 1, 4] }),
        event("mesh_interaction", { point: [1, 2, 3], uv: [0.1, 0.2] }),
        event("pointer_move", { ray: { origin: [1, 2, 3], direction: [0, 0, 1] } }),
        click,
        event("custom", { props: { position: "top" } }),
      ].map(read),
    ).toEqual([
      event("node_transform", { position: [1, 2, -3], rotation: [-0.1, -0.2, 0.3, 0.9] }),
      event("mesh_visibility", { bounds: [0, 0, -4, 1, 1, -1] }),
      event("mesh_interaction", { point: [1, 2, -3], uv: [0.1, 0.2] }),
      event("pointer_move", { ray: { origin: [1, 2, -3], direction: [0, 0, -1] } }),
      event("pointer_click", { hitPoint: [1, 2, -3], screen: [0.1, 0.2] }),
      event("custom", { props: { position: "top" } }),
    ]);
    expect(click).toMatchObject({ hitPoint: [1, 2, 3] }); // the recorded event stays as it is
  });

  it.each([
    ["without a session_start", undefined],
    ["without connector data", started()],
    ["from a left-handed scene", started({ ...right, coordinateSystem: { handedness: "left" } })],
    ["from another engine", started({ ...right, name: "three" })],
    ["with the marker", started({ ...right, worldFrame: "canonical" })],
  ])("passes a session %s through", (_, start) => {
    const read = createFrameReader();
    if (start) expect(read(start)).toBe(start);
    expect(read(click)).toBe(click);
  });

  it("converts once when a session is read twice, and forgets it on reset()", () => {
    const first = createFrameReader();
    const second = createFrameReader();
    second(first(started(right)));
    expect(second(first(click))).toMatchObject({ hitPoint: [1, 2, -3] });
    first.reset();
    expect(first(click)).toBe(click);
  });
});
