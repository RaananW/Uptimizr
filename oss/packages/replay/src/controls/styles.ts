/** The colors, light and dark. Each can be replaced with `--uptimizr-replay-<name>`. */
const COLORS: Record<string, [light: string, dark: string]> = {
  color: ["#171a21", "#eef1f6"],
  background: ["rgb(255 255 255 / 0.95)", "rgb(20 24 31 / 0.94)"],
  border: ["rgb(15 20 30 / 0.16)", "rgb(255 255 255 / 0.14)"],
  interaction: ["#257de0", "#4a9df5"],
  custom: ["#0a9a78", "#00b894"],
  scene: ["#c48700", "#e0a020"],
  error: ["#c92f45", "#f0595a"],
};

const colors = (value: (light: string, dark: string) => string): string =>
  Object.entries(COLORS)
    .map(([name, pair]) => `--${name}: var(--uptimizr-replay-${name}, ${value(...pair)});`)
    .join("\n");

/**
 * `light-dark()` follows the page's `color-scheme`. Browsers without it (before 2024) get the dark
 * colors, which are readable over any scene.
 */
const CSS = /* css */ `
:host {
  display: block;
}
.bar {
  ${colors((_, dark) => dark)}
}
@supports (color: light-dark(#fff, #000)) {
  .bar {
    ${colors((light, dark) => `light-dark(${light}, ${dark})`)}
  }
}
* {
  box-sizing: border-box;
}
[hidden] {
  display: none !important;
}

.bar {
  --accent: var(--uptimizr-replay-accent, var(--color));
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: var(--uptimizr-replay-radius, 12px);
  background: var(--background);
  box-shadow: 0 4px 16px rgb(0 0 0 / 0.18);
  color: var(--color);
  font: 500 13px/1 var(--uptimizr-replay-font, system-ui, sans-serif);
  -webkit-user-select: none;
  user-select: none;
  touch-action: manipulation;
}
/* Grows only once it has wrapped to its own row: the timeline takes the free space before that. */
.end {
  display: flex;
  flex: 1 0 auto;
  align-items: center;
  gap: 4px;
}
.time {
  margin-inline: 6px auto;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

button,
select {
  height: 34px;
  margin: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 34px;
  padding: 0;
}
button:hover,
select:hover:enabled {
  background: color-mix(in srgb, currentColor 12%, transparent);
}
button:focus-visible,
select:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
button svg {
  width: 20px;
  height: 20px;
  fill: currentColor;
}
select {
  field-sizing: content;
  padding: 0 4px;
  font-variant-numeric: tabular-nums;
}
select:disabled {
  opacity: 0.5;
  cursor: default;
}
option {
  background: Canvas;
  color: CanvasText;
}

.live {
  gap: 6px;
  padding: 0 8px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
.dot {
  width: 8px;
  height: 8px;
  border: 2px solid currentColor;
  border-radius: 50%;
  opacity: 0.7;
}
.live[data-following] .dot {
  border-color: var(--error);
  background: var(--error);
  opacity: 1;
  animation: pulse 2s ease-in-out infinite;
}
@keyframes pulse {
  50% {
    opacity: 0.4;
  }
}

/* The input does the work and is invisible. Its thumb is as wide as the drawn one, so both agree. */
.timeline {
  position: relative;
  flex: 1000 1 180px;
  height: 34px;
  direction: ltr;
}
input {
  -webkit-appearance: none;
  appearance: none;
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
  touch-action: none;
}
input::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 14px;
  height: 34px;
}
input::-moz-range-thumb {
  width: 14px;
  height: 34px;
  border: 0;
}
.rail {
  --at: 0;
  position: absolute;
  inset: 0 7px;
  pointer-events: none;
}
.track,
.played {
  position: absolute;
  inset: 17px -2px auto;
  height: 4px;
  border-radius: 2px;
  background: var(--color);
  opacity: 0.22;
}
.played {
  opacity: 1;
  background: var(--accent);
  transform: scaleX(var(--at));
  transform-origin: left;
}
.marks {
  position: absolute;
  top: 2px;
  left: 0;
  width: 100%;
  height: 13px;
  overflow: visible;
}
.marks path {
  fill: none;
  stroke-width: 2px;
  vector-effect: non-scaling-stroke;
}
.scene {
  stroke: var(--scene);
  background: var(--scene);
}
.interaction {
  stroke: var(--interaction);
  background: var(--interaction);
}
.custom {
  stroke: var(--custom);
  background: var(--custom);
}
.error {
  stroke: var(--error);
  background: var(--error);
}
/* As wide as the rail, so that moving it by a percentage needs no layout. */
.head {
  position: absolute;
  inset: 0;
  transform: translateX(calc(var(--at) * 100%));
}
.head::before {
  content: "";
  position: absolute;
  top: 12px;
  left: -7px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 2px var(--background);
}
input:focus-visible ~ .rail .head::before {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}

/* Slides along its own width too, so it never leaves the timeline. */
.tip {
  --at: 0;
  position: absolute;
  bottom: calc(100% + 12px);
  left: calc(7px + var(--at) * (100% - 14px));
  display: flex;
  gap: 10px;
  padding: 7px 9px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--background);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
  transform: translateX(calc(var(--at) * -100%));
}
.tip span {
  display: flex;
  align-items: center;
  gap: 5px;
}
.tip i {
  width: 3px;
  height: 11px;
  border-radius: 1px;
}

@media (prefers-reduced-motion: reduce) {
  .live .dot {
    animation: none !important;
  }
}
@media (forced-colors: active) {
  .track,
  .played,
  .head::before,
  .tip i,
  .live[data-following] .dot {
    forced-color-adjust: none;
  }
  .track {
    background: GrayText;
  }
  .played,
  .head::before {
    background: Highlight;
    box-shadow: none;
  }
}
`;

const sheets = new WeakMap<Document, CSSStyleSheet>();

/**
 * Style a shadow root without a `<style>` element, which a strict Content-Security-Policy blocks. Only
 * browsers without constructable stylesheets (Safari before 16.4) get one.
 */
export function applyStyles(root: ShadowRoot): void {
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  if (!view || !("adoptedStyleSheets" in root)) {
    if (root.querySelector("style")) return;
    const style = doc.createElement("style");
    style.textContent = CSS;
    root.append(style);
    return;
  }
  // A sheet only works in the document it was made for, and an element can move to another one.
  let sheet = sheets.get(doc);
  if (!sheet) {
    sheet = new view.CSSStyleSheet();
    sheet.replaceSync(CSS);
    sheets.set(doc, sheet);
  }
  root.adoptedStyleSheets = [sheet];
}
