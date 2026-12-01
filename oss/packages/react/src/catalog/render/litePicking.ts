// Hover labels and double-click focus for a Babylon Lite panel.
//
// Lite's mesh picker is an asynchronous GPU readback, so the Lite panels pick
// against their own data instead (marker spheres, proxy AABBs, …) with the
// helpers in `../lib/rayPick`. This wires that pick function to the canvas: a
// rAF-throttled hover that reports a label for the tooltip, and a double-click
// that re-pivots the orbit on the picked point, as the core panels do with
// `attachMeshHover` and `attachDoubleClickFocus`.

import { pointAt, type NearestHit, type PickRay } from "../lib/rayPick";
import type { HoverTip } from "../lib/sceneHover";
import type { LitePanel } from "./litePanel";

/** Options for {@link attachLitePicking}. */
export interface LitePickingOptions {
  /** What a hover hits: only candidates that carry a label matter, but any may occlude. */
  hover: (ray: PickRay) => NearestHit;
  /** What a double-click focuses on. */
  focus: (ray: PickRay) => NearestHit;
  onHover: (tip: HoverTip | null) => void;
}

/** Attach hover and double-click focus to `panel`'s canvas; returns the detach. */
export function attachLitePicking(
  panel: LitePanel,
  canvas: HTMLCanvasElement,
  options: LitePickingOptions,
): () => void {
  let frame = 0;
  let lastLabel: string | null = null;

  const onMove = (ev: PointerEvent) => {
    const x = ev.offsetX;
    const y = ev.offsetY;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const ray = panel.rayAt(x, y);
      const label = ray ? options.hover(ray).label : null;
      if (label) options.onHover({ label, x, y });
      else if (lastLabel !== null) options.onHover(null);
      lastLabel = label;
    });
  };
  const onLeave = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (lastLabel !== null) options.onHover(null);
    lastLabel = null;
  };
  const onDoubleClick = (ev: MouseEvent) => {
    const ray = panel.rayAt(ev.offsetX, ev.offsetY);
    if (!ray) return;
    const nearest = options.focus(ray);
    if (nearest.hit) panel.setTarget(pointAt(ray, nearest.t));
  };

  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("dblclick", onDoubleClick);
  return () => {
    canvas.removeEventListener("pointermove", onMove);
    canvas.removeEventListener("pointerleave", onLeave);
    canvas.removeEventListener("dblclick", onDoubleClick);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };
}
