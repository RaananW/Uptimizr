/**
 * Engine-free entry of `@uptimizr/overlay`. The projectors, which connect an overlay to an engine,
 * live at `@uptimizr/overlay/babylon`, `/babylon-lite`, `/three` and `/playcanvas`.
 */
export type {
  OverlayLayer,
  OverlayPoint,
  SceneProjector,
  ScreenOverlay,
  ScreenPoint,
} from "./types.js";
export { createScreenOverlay } from "./overlay.js";
export { createDotLayer, type DotLayer, type DotLayerOptions } from "./layers/dot.js";
export { createRippleLayer, type RippleLayer, type RippleLayerOptions } from "./layers/ripple.js";
export { createLabelLayer, type LabelLayer, type LabelLayerOptions } from "./layers/label.js";
export { createHeatLayer, type HeatLayer, type HeatLayerOptions } from "./layers/heat.js";
export { defaultColorRamp, type ColorRamp } from "./colorRamp.js";
