/**
 * `@uptimizr/replay/controls`: playback controls for a replay, as a custom element.
 *
 * Importing this doesn't register the element. Call one of the functions, so that bundlers keep it.
 */
import type { ReplayController } from "../types.js";
import { ReplayControlsElement } from "./element.js";

export type { ReplayControlsElement } from "./element.js";

const TAG = "uptimizr-replay-controls";

declare global {
  interface HTMLElementTagNameMap {
    "uptimizr-replay-controls": ReplayControlsElement;
  }
}

/**
 * Register `<uptimizr-replay-controls>`, so you can use it in your markup. Does nothing the second time,
 * and on a server.
 */
export function defineReplayControls(): void {
  if (typeof customElements === "undefined" || customElements.get(TAG)) return;
  customElements.define(TAG, ReplayControlsElement);
}

/** Create the controls for a replay. Add them to the page where you want them. */
export function createReplayControls(session?: ReplayController): ReplayControlsElement {
  defineReplayControls();
  const controls = document.createElement(TAG);
  controls.session = session;
  return controls;
}
