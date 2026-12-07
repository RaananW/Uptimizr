import { COLUMNS, MARK_KINDS, type MarkKind } from "./marks.js";

const SVG = "http://www.w3.org/2000/svg";

/** 24 x 24 px. */
export const ICONS = {
  play: "M8 5v14l11-7z",
  pause: "M6 5h4v14H6zm8 0h4v14h-4z",
  again:
    "M12 5V1L7 6l5 5V7c3.3 0 6 2.7 6 6s-2.7 6-6 6-6-2.7-6-6H4c0 4.4 3.6 8 8 8s8-3.6 8-8-3.6-8-8-8z",
  close:
    "M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z",
};

const MARK_LABELS: Record<MarkKind, string> = {
  interaction: "Interaction",
  custom: "Custom event",
  scene: "Scene change",
  error: "Error",
};

const SPEEDS = [0.5, 1, 2, 4, 8];

type Attributes = Record<string, string>;

function setAll(element: Element, attributes: Attributes, children: (Node | string)[]): void {
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children);
}

/** Built by hand because `innerHTML` is blocked on a page that enforces Trusted Types. */
function html<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  setAll(element, attributes, children);
  return element;
}

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Attributes,
  ...children: Node[]
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG, tag);
  setAll(element, attributes, children);
  return element;
}

const speedOption = (speed: number): HTMLOptionElement =>
  html("option", { value: String(speed) }, `${speed}×`);

function iconButton(part: string, icon: SVGPathElement): HTMLButtonElement {
  const image = svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, icon);
  return html("button", { type: "button", part }, image);
}

export type ControlsView = ReturnType<typeof createView>;

/** The elements of the controls, without any behavior. */
export function createView() {
  const playIcon = svg("path", { d: ICONS.play });
  const play = iconButton("play", playIcon);

  const slider = html("input", {
    type: "range",
    min: "0",
    max: "0",
    step: "any",
    part: "scrubber",
    "aria-label": "Time",
  });
  const marks = new Map(MARK_KINDS.map((kind) => [kind, svg("path", { class: kind })]));
  const rail = html(
    "div",
    { class: "rail" },
    html("div", { class: "track" }),
    html("div", { class: "played" }),
    svg(
      "svg",
      {
        class: "marks",
        part: "marks",
        viewBox: `0 0 ${COLUMNS} 1`,
        preserveAspectRatio: "none",
        "aria-hidden": "true",
      },
      ...marks.values(),
    ),
    html("div", { class: "head" }),
  );

  const tipTime = html("span");
  const tipKinds = new Map(
    MARK_KINDS.map((kind) => [
      kind,
      html("span", { hidden: "" }, html("i", { class: kind }), MARK_LABELS[kind]),
    ]),
  );
  const tip = html(
    "div",
    { class: "tip", part: "tip", hidden: "", "aria-hidden": "true" },
    tipTime,
    ...tipKinds.values(),
  );
  const timeline = html("div", { class: "timeline", part: "timeline" }, slider, rail, tip);

  const time = html("span", { class: "time", part: "time" });
  const live = html(
    "button",
    { type: "button", class: "live", part: "live" },
    html("span", { class: "dot" }),
    "LIVE",
  );
  const speed = html(
    "select",
    { part: "speed", "aria-label": "Speed", title: "Speed" },
    ...SPEEDS.map(speedOption),
  );
  const close = iconButton("close", svg("path", { d: ICONS.close }));
  setAttribute(close, "aria-label", "Close replay");
  setAttribute(close, "title", "Close replay");

  const bar = html(
    "div",
    { class: "bar", part: "bar", role: "group", "aria-label": "Session replay" },
    play,
    timeline,
    html("div", { class: "end" }, time, live, speed, close),
  );
  return {
    bar,
    play,
    playIcon,
    timeline,
    slider,
    rail,
    marks,
    tip,
    tipTime,
    tipKinds,
    time,
    live,
    speed,
    close,
  };
}

/** Touches the DOM only for a change, so it can be called on every frame. */
export function setAttribute(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

export function setText(element: Element, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

/** Selects a speed. The host may have set one that isn't in the list. */
export function showSpeed(select: HTMLSelectElement, speed: number): void {
  if (select.value === String(speed)) return;
  const options = Array.from(select.options);
  if (!options.some((option) => option.value === String(speed))) {
    const next = options.find((option) => Number(option.value) > speed);
    select.insertBefore(speedOption(speed), next ?? null);
  }
  select.value = String(speed);
}
