import type { OverlayLayer, SceneProjector, ScreenOverlay } from "./types.js";

/**
 * Lays a transparent 2D canvas over the projector's scene canvas and draws layers on it. It redraws
 * only when the view changed or a layer is dirty.
 *
 * The canvas is inserted right after the scene canvas, so it scrolls with it and stays under any
 * host UI drawn on top. It never receives pointer events.
 */
export function createScreenOverlay(projector: SceneProjector): ScreenOverlay {
  const source = projector.canvas;
  const doc = source.ownerDocument;
  const view = doc.defaultView;
  const canvas = doc.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!view || !ctx) throw new Error("@uptimizr/overlay: the page has no 2D canvas context.");

  canvas.setAttribute("aria-hidden", "true");
  canvas.dataset.uptimizrOverlay = "";
  // Inline, so a host rule like `canvas { width: 100% }` can't move it.
  Object.assign(canvas.style, {
    right: "auto",
    bottom: "auto",
    maxWidth: "none",
    maxHeight: "none",
    margin: "0",
    padding: "0",
    border: "0",
    background: "none",
    pointerEvents: "none",
  });

  const sourceStyle = view.getComputedStyle(source); // live: reads follow later changes
  let layout = "";
  let width = 0;
  let height = 0;

  let layers: readonly { layer: OverlayLayer; zIndex: number }[] = [];
  let visible = true;
  let stale = false; // a change that no layer reports: added, removed, shown again
  let drawnVersion: number | undefined;
  let disposed = false;

  /** Follows the scene canvas. Returns whether the drawing was lost or has the wrong size. */
  function syncLayout(): boolean {
    if (canvas.parentNode !== source.parentNode) {
      if (source.parentNode) source.after(canvas);
      else canvas.remove();
    }
    const ratio = view!.devicePixelRatio || 1;
    let left = source.offsetLeft + source.clientLeft;
    let top = source.offsetTop + source.clientTop;
    // Both canvases are placed relative to the offset parent, but a scrolling box below it moves only
    // the scene canvas. (A fixed canvas has no offset parent, and does not scroll.)
    if (source.offsetParent) {
      let box = source.parentElement;
      for (; box && box !== source.offsetParent; box = box.parentElement) {
        left -= box.scrollLeft;
        top -= box.scrollTop;
      }
    }
    const position = sourceStyle.position === "fixed" ? "fixed" : "absolute";
    const zIndex = sourceStyle.zIndex || "auto";
    width = source.clientWidth;
    height = source.clientHeight;

    const next = [position, zIndex, left, top, width, height, ratio].join();
    if (next === layout) return false;
    layout = next;
    Object.assign(canvas.style, {
      position,
      zIndex,
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
    });
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width === pixelWidth && canvas.height === pixelHeight) return false;
    canvas.width = pixelWidth; // also clears it
    canvas.height = pixelHeight;
    return true;
  }

  function draw(nowMs: number): void {
    ctx!.setTransform(1, 0, 0, 1, 0, 0);
    ctx!.clearRect(0, 0, canvas.width, canvas.height);
    stale = false;
    if (width === 0 || height === 0) return; // the scene canvas is hidden
    for (const { layer } of layers) {
      ctx!.save();
      ctx!.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
      layer.draw(ctx!, projector, nowMs);
      ctx!.restore();
    }
  }

  function update(): void {
    if (!visible || layers.length === 0) return;
    const nowMs = performance.now();
    const resized = syncLayout();
    const version = projector.viewVersion();
    if (
      resized ||
      stale ||
      version !== drawnVersion ||
      layers.some(({ layer }) => layer.isDirty?.(nowMs))
    ) {
      drawnVersion = version;
      draw(nowMs);
    }
  }

  // The projector reports each render, which keeps marks in step with the scene. An app that renders
  // on demand may not render for a while, so an animation frame without a render updates as well.
  let rendered = false;
  let raf: number | undefined;

  function tick(): void {
    raf = view!.requestAnimationFrame(tick);
    if (!rendered) update();
    rendered = false;
  }

  /** Runs the animation frame loop only while there is something to show. */
  function syncLoop(): void {
    const wanted = !disposed && visible && layers.length > 0;
    if (wanted && raf === undefined) {
      raf = view!.requestAnimationFrame(tick);
    } else if (!wanted && raf !== undefined) {
      view!.cancelAnimationFrame(raf);
      raf = undefined;
    }
  }

  const offFrame = projector.onFrame(() => {
    rendered = true;
    update();
  });
  syncLayout();

  return {
    addLayer(layer, zIndex = 0) {
      if (disposed) return () => {};
      const entry = { layer, zIndex };
      layers = [...layers, entry].sort((a, b) => a.zIndex - b.zIndex);
      stale = true;
      syncLoop();
      return () => {
        if (!layers.includes(entry)) return;
        layers = layers.filter((other) => other !== entry);
        stale = true;
        if (layers.length === 0) draw(performance.now()); // nothing will redraw, so clear now
        syncLoop();
      };
    },
    setVisible(next) {
      if (disposed || next === visible) return;
      visible = next;
      canvas.style.display = visible ? "" : "none";
      stale = true;
      syncLoop();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      layers = [];
      syncLoop();
      offFrame();
      canvas.remove();
    },
  };
}
