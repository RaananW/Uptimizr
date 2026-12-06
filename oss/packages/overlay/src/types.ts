/** Where a world point lands on the scene canvas. */
export interface ScreenPoint {
  /** CSS pixels from the left edge of the canvas. */
  x: number;
  /** CSS pixels from the top edge of the canvas. */
  y: number;
  /** Distance in front of the camera, along its view direction, in world units. */
  depth: number;
}

/** Connects an overlay to one engine: where a world point is on screen, and when that changes. */
export interface SceneProjector {
  /** The canvas the scene is rendered to. */
  readonly canvas: HTMLCanvasElement;
  /**
   * Canonical (left-handed, y-up) world point to CSS pixels on the canvas, as of the last
   * {@link viewVersion} call or rendered frame. `null` behind the camera or outside its frustum.
   */
  project(point: readonly [number, number, number]): ScreenPoint | null;
  /** Calls `cb` after each render of the view. Returns the unsubscribe function. */
  onFrame(cb: () => void): () => void;
  /** Changes when the camera, its viewport or the canvas size changes; constant for a still view. */
  viewVersion(): number;
  /** Detaches from the engine. The host's scene, camera and renderer are left as they were. */
  dispose(): void;
}

/** One thing drawn on the overlay. */
export interface OverlayLayer {
  /**
   * Draws the whole layer, in CSS pixels, on a canvas that has just been cleared. The context state
   * is restored afterwards.
   */
  draw(ctx: CanvasRenderingContext2D, projector: SceneProjector, nowMs: number): void;
  /**
   * Whether the layer must be drawn again although the view is still. It is called once per frame
   * and must not change anything. `nowMs` is `performance.now()`.
   */
  isDirty?(nowMs: number): boolean;
}

/** A transparent canvas over the scene canvas. */
export interface ScreenOverlay {
  /** Adds a layer; a higher `zIndex` (default 0) is drawn on top. Returns the remove function. */
  addLayer(layer: OverlayLayer, zIndex?: number): () => void;
  setVisible(visible: boolean): void;
  /** Removes the canvas and stops listening to the projector, which the caller still owns. */
  dispose(): void;
}

/**
 * Where to draw a mark: a canonical world point (`[x, y, z]`, like `hitPoint` on an event), or a
 * fixed place on the canvas (`[x, y]` from 0 to 1 with the origin at the top left, like `screen`).
 */
export type OverlayPoint = readonly [number, number, number] | readonly [number, number];
