import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createScreenOverlay } from "../overlay.js";
import type { OverlayLayer } from "../types.js";
import { makeCanvas, makeContext, makeProjector, setBox, type FakeContext } from "./helpers.js";

let ctx: FakeContext;
let frames: Map<number, FrameRequestCallback>;

/** Runs the animation frames that are due, as the browser would. */
function animationFrame(): void {
  const due = [...frames.values()];
  frames.clear();
  for (const cb of due) cb(0);
}

function setPixelRatio(value: number): void {
  Object.defineProperty(document.defaultView, "devicePixelRatio", { configurable: true, value });
}

beforeEach(() => {
  ctx = makeContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx as never);
  frames = new Map();
  let id = 0;
  const view = document.defaultView!;
  vi.spyOn(view, "requestAnimationFrame").mockImplementation((cb) => {
    frames.set(++id, cb);
    return id;
  });
  vi.spyOn(view, "cancelAnimationFrame").mockImplementation((frame) => void frames.delete(frame));
  setPixelRatio(1);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function setup() {
  const source = makeCanvas();
  const after = document.createElement("div");
  document.body.append(source, after);
  const projector = makeProjector(source);
  const overlay = createScreenOverlay(projector);
  const canvas = document.querySelector<HTMLCanvasElement>("[data-uptimizr-overlay]")!;
  return { source, after, projector, overlay, canvas };
}

const makeLayer = () => ({ draw: vi.fn<OverlayLayer["draw"]>() });

describe("the overlay canvas", () => {
  it("sits right after the scene canvas and lets pointer events through", () => {
    const { source, after, canvas } = setup();
    expect(source.nextSibling).toBe(canvas);
    expect(canvas.nextSibling).toBe(after);
    expect(canvas.style.pointerEvents).toBe("none");
    expect(canvas.getAttribute("aria-hidden")).toBe("true");
  });

  it("follows position, size and device pixel ratio, and draws in CSS pixels", () => {
    const { source, projector, overlay, canvas } = setup();
    const layer = makeLayer();
    overlay.addLayer(layer);
    projector.render();
    expect([canvas.width, canvas.height]).toEqual([800, 400]);

    setBox(source, {
      offsetLeft: 30,
      offsetTop: 20,
      clientLeft: 2, // a border
      clientWidth: 500,
      clientHeight: 250,
    });
    setPixelRatio(2);
    projector.render();
    expect([canvas.width, canvas.height]).toEqual([1000, 500]);
    expect(canvas.style.position).toBe("absolute");
    expect([canvas.style.left, canvas.style.top]).toEqual(["32px", "20px"]);
    expect([canvas.style.width, canvas.style.height]).toEqual(["500px", "250px"]);
    expect(ctx.setTransform).toHaveBeenLastCalledWith(2, 0, 0, 2, 0, 0);
    expect(layer.draw).toHaveBeenCalledTimes(2);
  });

  it("moves without redrawing when only the position changes", () => {
    const { source, projector, overlay, canvas } = setup();
    const layer = makeLayer();
    overlay.addLayer(layer);
    projector.render();
    setBox(source, { offsetTop: 99 });
    projector.render();
    expect(canvas.style.top).toBe("99px");
    expect(layer.draw).toHaveBeenCalledTimes(1);
  });

  it("is fixed and stacked like a fixed scene canvas", () => {
    const { source, projector, overlay, canvas } = setup();
    overlay.addLayer(makeLayer());
    source.style.position = "fixed";
    source.style.zIndex = "3";
    projector.render();
    expect(canvas.style.position).toBe("fixed");
    expect(canvas.style.zIndex).toBe("3");
  });

  it("scrolls along in a box that is not the offset parent", () => {
    const { source, projector, overlay, canvas } = setup();
    overlay.addLayer(makeLayer());
    const scroller = document.createElement("div");
    document.body.append(scroller);
    scroller.append(source);
    setBox(source, { offsetTop: 90, offsetParent: document.body });
    scroller.scrollTop = 70;
    projector.render();
    expect(canvas.style.top).toBe("20px");
  });

  it("follows the scene canvas to another parent", () => {
    const { source, projector, overlay, canvas } = setup();
    overlay.addLayer(makeLayer());
    const parent = document.createElement("section");
    document.body.append(parent);
    parent.append(source);
    projector.render();
    expect(source.nextSibling).toBe(canvas);
  });

  it("draws nothing while the scene canvas has no size", () => {
    const { source, projector, overlay } = setup();
    const layer = makeLayer();
    setBox(source, { clientWidth: 0, clientHeight: 0 });
    overlay.addLayer(layer);
    projector.render();
    expect(layer.draw).not.toHaveBeenCalled();
    setBox(source, { clientWidth: 800, clientHeight: 400 });
    projector.render();
    expect(layer.draw).toHaveBeenCalledTimes(1);
  });
});

describe("redrawing", () => {
  it("redraws when the view changed, and not for a still one", () => {
    const { projector, overlay } = setup();
    const layer = makeLayer();
    overlay.addLayer(layer);
    projector.render();
    projector.render();
    expect(layer.draw).toHaveBeenCalledTimes(1);
    projector.render(true);
    expect(layer.draw).toHaveBeenCalledTimes(2);
  });

  it("redraws all layers, from low to high zIndex, when one is dirty", () => {
    const { projector, overlay } = setup();
    let order: string[] = [];
    let dirty = true;
    const layer = (name: string): OverlayLayer => ({ draw: () => void order.push(name) });
    overlay.addLayer(layer("top"), 5);
    overlay.addLayer(layer("first"));
    overlay.addLayer({ ...layer("second"), isDirty: () => dirty });
    overlay.addLayer(layer("bottom"), -1);
    projector.render();
    order = [];
    projector.render();
    expect(order).toEqual(["bottom", "first", "second", "top"]);
    dirty = false;
    projector.render();
    expect(order).toHaveLength(4);
    expect(ctx.save).toHaveBeenCalledTimes(8);
    expect(ctx.restore).toHaveBeenCalledTimes(8);
  });

  it("redraws on animation frames while the engine is not rendering", () => {
    const { projector, overlay } = setup();
    const layer = { ...makeLayer(), isDirty: () => true };
    overlay.addLayer(layer);
    animationFrame();
    animationFrame();
    expect(layer.draw).toHaveBeenCalledTimes(2);
    // An engine that renders drives the overlay itself: no second draw in the same frame.
    projector.render();
    animationFrame();
    expect(layer.draw).toHaveBeenCalledTimes(3);
  });

  it("clears once when the last layer goes away, then stays idle", () => {
    const { projector, overlay } = setup();
    const removeA = overlay.addLayer(makeLayer());
    const removeB = overlay.addLayer(makeLayer());
    projector.render();
    ctx.clearRect.mockClear();

    removeA();
    expect(ctx.clearRect).not.toHaveBeenCalled(); // the next frame redraws the other one
    removeB();
    removeB();
    projector.render(true);
    expect(ctx.clearRect).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(0);
  });

  it("stops while hidden and redraws when shown again", () => {
    const { projector, overlay, canvas } = setup();
    const layer = makeLayer();
    overlay.addLayer(layer);
    projector.render();
    overlay.setVisible(false);
    projector.render(true);
    expect(canvas.style.display).toBe("none");
    expect(frames.size).toBe(0);
    expect(layer.draw).toHaveBeenCalledTimes(1);
    overlay.setVisible(true);
    projector.render();
    expect(canvas.style.display).not.toBe("none");
    expect(layer.draw).toHaveBeenCalledTimes(2);
  });
});

it("cleans up on dispose and leaves the projector to its owner", () => {
  const { projector, overlay, canvas } = setup();
  const layer = makeLayer();
  const remove = overlay.addLayer(layer);
  overlay.dispose();
  overlay.dispose();
  remove();
  overlay.addLayer(layer);
  overlay.setVisible(true);
  projector.render(true);
  expect(canvas.isConnected).toBe(false);
  expect(projector.listeners.size).toBe(0);
  expect(frames.size).toBe(0);
  expect(layer.draw).not.toHaveBeenCalled();
  expect(projector.dispose).not.toHaveBeenCalled();
});
