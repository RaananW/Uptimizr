import { describe, expect, it } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { Marks } from "../controls/marks.js";

const BASE = 1_000_000;
const at = (ms: number, type: string, fields: object = {}): AnyEvent =>
  ({ type, ts: BASE + ms, ...fields }) as AnyEvent;

function marksOf(...events: AnyEvent[]): Marks {
  const marks = new Marks();
  marks.add(events, BASE);
  return marks;
}

describe("Marks", () => {
  it("marks what the visitor did and what went wrong, and no samples", () => {
    const paths = marksOf(
      at(0, "camera_sample"),
      at(100, "pointer_click"),
      at(150, "mesh_interaction", { kind: "hover" }),
      at(200, "mesh_interaction", { kind: "grab" }),
      at(300, "custom"),
      at(400, "scene_change"),
      at(500, "runtime_error"),
      at(600, "graphics_diagnostic", { severity: "warning" }),
      at(700, "graphics_diagnostic", { severity: "fatal" }),
      at(800, "pointer_move"),
    ).draw(1000);
    expect(Object.fromEntries(paths!)).toEqual({
      interaction: "M100 0.3V1M200 0.3V1",
      custom: "M300 0.3V1",
      scene: "M400 0.3V1",
      error: "M500 0V1M700 0V1",
    });
  });

  it("merges marks that are drawn at the same place", () => {
    const marks = new Marks();
    const clicks = Array.from({ length: 5000 }, (_, i) => at(i * 1000, "pointer_click"));
    marks.add(clicks, BASE);
    const path = marks.draw(5_000_000)!.get("interaction")!;
    expect(path.split("M")).toHaveLength(1001 + 1);
  });

  it("draws again only for a new mark, or when marks have moved by a column", () => {
    const marks = marksOf(at(0, "custom"));
    expect(marks.draw(0)!.get("custom")).toBe("M0 0.3V1");
    expect(marks.draw(0)).toBeNull();
    marks.add([at(10_000, "custom")], BASE);
    expect(marks.draw(100_000)!.get("custom")).toBe("M0 0.3V1M100 0.3V1");
    expect(marks.draw(100_099)).toBeNull();
    marks.add([at(100_099, "camera_sample")], BASE);
    expect(marks.draw(100_099)).toBeNull();
    expect(marks.draw(200_000)!.get("custom")).toBe("M0 0.3V1M50 0.3V1");
  });

  it("puts an event from before time zero at the start", () => {
    expect(marksOf(at(-50, "custom")).draw(1000)!.get("custom")).toBe("M0 0.3V1");
  });

  it("finds the kinds near a place", () => {
    const marks = marksOf(at(100, "custom"), at(105, "runtime_error"), at(900, "pointer_click"));
    expect(marks.near(102, 5)).toEqual([]); // nothing is drawn yet
    marks.draw(1000);
    expect(marks.near(102, 5)).toEqual(["custom", "error"]);
    expect(marks.near(96, 5)).toEqual(["custom"]);
    expect(marks.near(500, 5)).toEqual([]);
  });
});
