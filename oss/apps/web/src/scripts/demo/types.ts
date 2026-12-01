// The contract between the hero demo's tab controller and its two render
// backends: Babylon Lite (WebGPU) and the Babylon core fallback (WebGL). Each
// backend draws every tab from `./layout`. Type-only: loads no engine.

/** A built demo scene, whichever engine draws it. */
export interface DemoScene {
  /** Show tab `index` (in `TAB_META` order), hide the others, and frame the camera. */
  show(index: number): void;
  dispose(): void;
}

/** Options for a backend build. */
export interface DemoSceneOptions {
  /** True when the visitor prefers reduced motion: no auto-rotation. */
  reduced: boolean;
}

/** A backend module's entry point. Rejects when the engine can't start. */
export type BuildDemoScene = (
  canvas: HTMLCanvasElement,
  options: DemoSceneOptions,
) => Promise<DemoScene>;
