import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultColorRamp } from "../colorRamp.js";
import { createDotLayer } from "../layers/dot.js";
import { createHeatLayer, type HeatLayerOptions } from "../layers/heat.js";
import { createLabelLayer } from "../layers/label.js";
import { createRippleLayer } from "../layers/ripple.js";
import type { OverlayLayer } from "../types.js";
import { makeCanvas, makeContext, makeProjector, setBox, type FakeContext } from "./helpers.js";

let ctx: FakeContext;
let projector: ReturnType<typeof makeProjector>;
const draw = (layer: OverlayLayer) => layer.draw(ctx as never, projector, performance.now());
const isDirty = (layer: OverlayLayer) => layer.isDirty!(performance.now());

beforeEach(() => {
  ctx = makeContext();
  projector = makeProjector();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("dot", () => {
  it("draws at a world point and at a screen point", () => {
    const dot = createDotLayer({ radius: 5 });
    expect(isDirty(dot)).toBe(false);
    dot.set([120, 80, 1]);
    expect(isDirty(dot)).toBe(true);
    draw(dot);
    expect(isDirty(dot)).toBe(false);
    expect(ctx.arc).toHaveBeenLastCalledWith(120, 80, 5, 0, Math.PI * 2);

    dot.set([0.25, 0.5]); // of 800 x 400
    draw(dot);
    expect(ctx.arc).toHaveBeenLastCalledWith(200, 200, 5, 0, Math.PI * 2);
  });

  it("draws nothing for a point that is not visible, or once cleared", () => {
    const dot = createDotLayer();
    dot.set([120, 80, -1]);
    draw(dot);
    dot.set([120, 80, 1]);
    dot.clear();
    expect(isDirty(dot)).toBe(true);
    draw(dot);
    expect(ctx.arc).not.toHaveBeenCalled();
  });
});

describe("ripple", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["performance"] }));

  it("grows and fades, then asks for one more draw that wipes it", () => {
    const ripple = createRippleLayer({ radius: 20, durationMs: 100 });
    ripple.add([50, 50, 1]);
    const alphas: number[] = [];
    ctx.stroke.mockImplementation(() => void alphas.push(ctx.globalAlpha));
    draw(ripple);
    vi.advanceTimersByTime(50);
    draw(ripple);
    expect(ctx.arc.mock.calls.map((call) => call[2])).toEqual([0, 15]);
    expect(alphas).toEqual([1, 0.5]);

    vi.advanceTimersByTime(50);
    expect(isDirty(ripple)).toBe(true);
    draw(ripple);
    expect(ctx.arc).toHaveBeenCalledTimes(2);
    expect(isDirty(ripple)).toBe(false);
  });

  it("clears running ripples", () => {
    const ripple = createRippleLayer();
    ripple.clear();
    expect(isDirty(ripple)).toBe(false);
    ripple.add([50, 50, 1]);
    ripple.clear();
    expect(isDirty(ripple)).toBe(true);
    draw(ripple);
    expect(ctx.arc).not.toHaveBeenCalled();
    expect(isDirty(ripple)).toBe(false);
  });
});

describe("label", () => {
  // Ten characters are 60 px wide here, 76 with padding; the label is 22 px high.
  it("is centered above its point", () => {
    const label = createLabelLayer();
    label.set([400, 200, 1], "front-door");
    expect(isDirty(label)).toBe(true);
    draw(label);
    expect(ctx.roundRect).toHaveBeenLastCalledWith(362, 166, 76, 22, 4);
    expect(ctx.fillText).toHaveBeenLastCalledWith("front-door", 370, 177);
    label.clear();
    draw(label);
    expect(ctx.fillText).toHaveBeenCalledTimes(1);
  });

  it("stays on the canvas", () => {
    const label = createLabelLayer();
    label.set([795, 10, 1], "front-door");
    draw(label);
    expect(ctx.roundRect).toHaveBeenLastCalledWith(724, 22, 76, 22, 4);
  });
});

describe("heat", () => {
  let heatCtx: FakeContext;
  beforeEach(() => {
    heatCtx = makeContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => heatCtx as never);
  });

  // A radius of 12 gives cells of 2 px, so cell centers are at odd pixels.
  const gray: HeatLayerOptions = { radius: 12, ramp: (t) => [t, t, t] };

  /** [red, alpha] of the cell that covers a CSS pixel. */
  function pixelAt(x: number, y: number): [number, number] {
    const { data, width } = heatCtx.putImageData.mock.lastCall![0];
    const i = (Math.floor(y / 2) * width + Math.floor(x / 2)) * 4;
    return [data[i], data[i + 3]];
  }

  it("is hottest at the point, falls off, and ends at the radius", () => {
    const heat = createHeatLayer(gray);
    heat.add([101, 101, 1]);
    draw(heat);
    expect(pixelAt(101, 101)).toEqual([255, 255]);
    expect(pixelAt(107, 101)[0]).toBe(Math.round(255 * (1 - 0.5 ** 2) ** 2)); // half way out
    expect(pixelAt(113, 101)).toEqual([0, 0]);
    expect(ctx.drawImage.mock.lastCall!.slice(1)).toEqual([0, 0, 800, 400]);
  });

  it("adds up points by weight, relative to the hottest spot or to `max`", () => {
    const fill = (options: HeatLayerOptions) => {
      const heat = createHeatLayer(options);
      heat.add([101, 101, 1]);
      heat.add([101, 101, 1], 3);
      heat.add([301, 101, 1], 2);
      heat.add([501, 101, 1], Number.NaN);
      heat.add([501, 101, 1], -4);
      heat.add([701, 101, -1], 100); // behind the camera
      draw(heat);
    };
    fill(gray);
    expect(pixelAt(101, 101)[0]).toBe(255);
    expect(pixelAt(301, 101)[0]).toBe(128);
    expect(pixelAt(501, 101)[0]).toBe(0);
    fill({ ...gray, max: 8 });
    expect(pixelAt(101, 101)[0]).toBe(128);
  });

  it("accepts screen points and clips spots at the canvas edge", () => {
    const heat = createHeatLayer(gray);
    heat.add([0, 0]);
    heat.add([1, 1]);
    draw(heat);
    expect(pixelAt(1, 1)[0]).toBeGreaterThan(200);
    expect(pixelAt(799, 399)[0]).toBeGreaterThan(200);
    expect(pixelAt(799, 1)[0]).toBe(0);
    expect(pixelAt(1, 399)[0]).toBe(0);
  });

  it("is rebuilt only when its points or the view change", () => {
    const heat = createHeatLayer();
    heat.add([101, 101, 1]);
    draw(heat);
    draw(heat); // another layer was dirty
    expect(heatCtx.putImageData).toHaveBeenCalledTimes(1);
    expect(ctx.drawImage).toHaveBeenCalledTimes(2);
    projector.render(true);
    draw(heat);
    expect(heatCtx.putImageData).toHaveBeenCalledTimes(2);
    heat.add([101, 101, 1]);
    expect(isDirty(heat)).toBe(true);
    draw(heat);
    expect(heatCtx.putImageData).toHaveBeenCalledTimes(3);
    heat.clear();
    expect(isDirty(heat)).toBe(true);
    draw(heat);
    expect(ctx.drawImage).toHaveBeenCalledTimes(4);
  });

  it("is not rebuilt for a camera move when all points are on the canvas", () => {
    const heat = createHeatLayer();
    heat.add([0.5, 0.5]);
    draw(heat);
    projector.render(true);
    draw(heat);
    expect(heatCtx.putImageData).toHaveBeenCalledTimes(1);
    setBox(projector.canvas, { clientWidth: 600 });
    draw(heat);
    expect(heatCtx.putImageData).toHaveBeenCalledTimes(2);
    heat.add([101, 101, 1]);
    draw(heat);
    projector.render(true);
    draw(heat);
    expect(heatCtx.putImageData).toHaveBeenCalledTimes(4);
  });

  it("draws nothing on a canvas without size", () => {
    projector = makeProjector(makeCanvas(0, 0));
    const heat = createHeatLayer();
    heat.add([101, 101, 1]);
    draw(heat);
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });
});

it("runs the default ramp from blue to white and clamps its input", () => {
  expect(defaultColorRamp(0)).toEqual([0, 0.1, 0.9]);
  expect(defaultColorRamp(1)).toEqual([1, 1, 1]);
  expect(defaultColorRamp(-1)).toEqual(defaultColorRamp(0));
  expect(defaultColorRamp(2)).toEqual(defaultColorRamp(1));
  expect(defaultColorRamp(Number.NaN)).toEqual(defaultColorRamp(0));
});
