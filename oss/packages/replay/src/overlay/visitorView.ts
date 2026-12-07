import type { OverlayPoint } from "@uptimizr/overlay";
import type { AnyEvent } from "@uptimizr/schema";

type ScreenPosition = readonly [number, number];

/** A pointer position as events carry it: on the visitor's canvas, in the world, or both. */
export interface PointerPosition {
  screen?: ScreenPosition;
  hitPoint?: readonly [number, number, number];
}

/**
 * Maps positions on the visitor's canvas to the viewer's.
 *
 * Both cameras have the same vertical field of view, so a wider canvas shows more at the
 * sides: `y` is the same on both, and the distance from the center in `x` scales with the
 * aspect ratio. A phone session replayed on a desktop would otherwise put the cursor
 * hundreds of pixels beside the object it pointed at.
 */
export interface VisitorView {
  apply(event: AnyEvent): void;
  reset(): void;
  /**
   * For a mark that belongs to the pointer, like the cursor. It prefers `screen`: a pointer
   * at rest stays where it is on the canvas while the camera moves, its `hitPoint` doesn't.
   */
  onCanvas(position: PointerPosition, canvas: HTMLCanvasElement): OverlayPoint | undefined;
  /** For a mark that belongs to the scene, like a click. It prefers `hitPoint`, which moves with it. */
  inScene(position: PointerPosition, canvas: HTMLCanvasElement): OverlayPoint | undefined;
}

export function createVisitorView(): VisitorView {
  /**
   * From `camera_sample`, which not every connector adds it to. `viewport_resize` doesn't help:
   * it has the size of the browser window, and the canvas may be only a part of that.
   */
  let aspect: number | undefined;

  /** `undefined` when the place can't be known. */
  function map(
    screen: ScreenPosition | undefined,
    canvas: HTMLCanvasElement,
  ): ScreenPosition | undefined {
    if (!screen) return undefined;
    const fromCenter = screen[0] - 0.5;
    // The center, where a locked pointer always is, is the same for every aspect ratio.
    if (fromCenter === 0) return screen;
    if (aspect === undefined || canvas.clientWidth === 0) return undefined;
    const own = canvas.clientWidth / canvas.clientHeight;
    return [0.5 + (fromCenter * aspect) / own, screen[1]];
  }

  return {
    apply(event) {
      if (event.type === "camera_sample") aspect = event.aspect ?? aspect;
    },
    reset() {
      aspect = undefined;
    },
    onCanvas: ({ screen, hitPoint }, canvas) => map(screen, canvas) ?? hitPoint ?? screen,
    inScene: ({ screen, hitPoint }, canvas) => hitPoint ?? map(screen, canvas) ?? screen,
  };
}
