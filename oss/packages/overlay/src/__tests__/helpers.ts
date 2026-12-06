import { vi } from "vitest";
import type { SceneProjector } from "../types.js";

/** jsdom has no layout, so give an element the box a browser would. */
export function setBox(
  element: HTMLElement,
  box: {
    offsetParent?: Element;
    offsetLeft?: number;
    offsetTop?: number;
    clientLeft?: number;
    clientWidth?: number;
    clientHeight?: number;
  },
): void {
  for (const [key, value] of Object.entries(box)) {
    Object.defineProperty(element, key, { configurable: true, value });
  }
}

export function makeCanvas(width = 800, height = 400): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  setBox(canvas, { clientWidth: width, clientHeight: height });
  return canvas;
}

/** The parts of a 2D context the package uses, as mocks. */
export function makeContext() {
  return {
    globalAlpha: 1,
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    roundRect: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
    drawImage: vi.fn(),
    createImageData: vi.fn((width: number, height: number) => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
    })),
    putImageData: vi.fn(),
  };
}
export type FakeContext = ReturnType<typeof makeContext>;

/** A projector whose world is the canvas: x and y are pixels, and z is the depth. */
export function makeProjector(canvas = makeCanvas()) {
  const listeners = new Set<() => void>();
  let version = 1;
  const projector: SceneProjector = {
    canvas,
    project: ([x, y, depth]) => (depth > 0 ? { x, y, depth } : null),
    viewVersion: () => version,
    onFrame(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    dispose: vi.fn(),
  };
  return {
    ...projector,
    listeners,
    /** The engine rendered; `moved` says whether the view is a different one. */
    render(moved = false) {
      if (moved) version++;
      for (const cb of listeners) cb();
    },
  };
}
