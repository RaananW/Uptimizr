import type { ReplaySession } from "../session.js";
import type { ReplayController, ReplayTimeline } from "../types.js";
import { COLUMNS, Marks } from "./marks.js";
import { applyStyles } from "./styles.js";
import { clock, spokenTime } from "./time.js";
import { createView, ICONS, setAttribute, setText, showSpeed } from "./view.js";

/** Nothing can be shown on a server, but importing the module there must work. */
const Base = typeof HTMLElement === "undefined" ? (class {} as typeof HTMLElement) : HTMLElement;

/**
 * What starts in the controls stays there, so that it doesn't orbit the scene or press its keys. Moves and
 * releases of the pointer pass: they may end a drag that started in the scene.
 */
const KEPT_EVENTS = [
  "pointerdown",
  "mousedown",
  "touchstart",
  "click",
  "dblclick",
  "contextmenu",
  "wheel",
  "keydown",
  "keypress",
] as const;

const isSession = (controller: ReplayController): controller is ReplaySession =>
  "isDisposed" in controller;

const hasTimeline = (
  controller: ReplayController,
): controller is ReplayController & ReplayTimeline => "startTs" in controller;

/**
 * `<uptimizr-replay-controls>`: play and pause, speed, a timeline with event marks, the way back to live,
 * and a button that ends the replay. It shows nothing while it has no {@link session}.
 *
 * @fires close - The user wants to end the replay. The element then disposes the session, unless a
 * listener calls `preventDefault()`.
 */
export class ReplayControlsElement extends Base {
  readonly #root = this.attachShadow({ mode: "open" });
  readonly #view = createView();
  #session: ReplayController | null = null;
  #marks = new Marks();
  #unsubscribe: (() => void)[] = [];

  #frame = 0;
  /** Where the user wants to be. The next frame seeks there, however often it changes until then. */
  #target: number | null = null;
  /** The pointer is down on the timeline. Until it is up, only the user moves the thumb. */
  #held = false;
  /** Playback was running when the user started to drag. */
  #resume = false;
  /** The duration the timeline shows. */
  #shownMs = 0;
  /** The pointer over the timeline: its position from 0 to 1, and how far around it to look for marks. */
  #hover: { at: number; reach: number } | null = null;
  /** Keys that went down in the controls. */
  readonly #keys = new Set<string>();

  constructor() {
    super();
    const { bar, play, slider, timeline, live, speed, close } = this.#view;
    this.#root.append(bar);

    play.addEventListener("click", () => this.#togglePlay());
    live.addEventListener("click", () => this.#session?.goLive());
    close.addEventListener("click", () => this.#close());
    speed.addEventListener("change", () => this.#session?.setSpeed(Number(speed.value)));
    slider.addEventListener("input", () => this.#onSliderInput());
    slider.addEventListener("keydown", (event) => this.#onSliderKey(event));
    slider.addEventListener("pointerdown", (event) => this.#onSliderDown(event));
    timeline.addEventListener("pointermove", (event) => this.#onHover(event));
    timeline.addEventListener("pointerleave", () => this.#onHover(null));
    // A controller that isn't ours may not report what its methods change.
    for (const type of ["click", "change"]) bar.addEventListener(type, () => this.#update());
    this.#keepInput();

    // Set by the page before this element was defined, which hides the property of the class.
    if (Object.hasOwn(this, "session")) {
      const { session } = this;
      delete (this as Partial<this>).session;
      this.session = session;
    }
    this.#render();
  }

  /**
   * The replay to control: a `ReplaySession`, a `ReplayPlayer` or another `ReplayController`. Becomes `null`
   * when the session is disposed, by the close button or elsewhere.
   */
  get session(): ReplayController | null {
    return this.#session;
  }

  set session(session: ReplayController | null | undefined) {
    if ((session ?? null) === this.#session) return;
    this.#unbind();
    this.#session = session ?? null;
    if (this.isConnected) this.#bind();
    this.#render();
  }

  connectedCallback(): void {
    applyStyles(this.#root);
    this.#bind();
    this.#render();
  }

  disconnectedCallback(): void {
    this.#unbind();
  }

  #bind(): void {
    this.#unbind();
    const session = this.#session;
    if (!session) return;
    if (isSession(session)) {
      if (session.isDisposed) {
        this.#session = null;
        return;
      }
      this.#unsubscribe.push(session.on("dispose", () => (this.session = null)));
    }
    for (const type of ["progress", "playing", "mode", "complete"] as const) {
      this.#unsubscribe.push(session.on(type, () => this.#update()));
    }
    this.#marks = new Marks();
    if (hasTimeline(session)) {
      this.#marks.add(session.events, session.startTs);
      this.#unsubscribe.push(
        session.on("append", (events) => {
          this.#marks.add(events, session.startTs);
          this.#update();
        }),
      );
    }
  }

  #unbind(): void {
    this.#release(); // a drag in progress ends here, and doesn't leave the session paused
    for (const off of this.#unsubscribe) off();
    this.#unsubscribe = [];
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#target = null;
  }

  /** Show the current state in the next frame. */
  #update(): void {
    this.#frame ||= requestAnimationFrame(() => {
      const moved = this.#seek();
      this.#frame = 0; // after the seek, whose own events are shown by this frame
      this.#render(moved);
    });
  }

  #seek(): boolean {
    const target = this.#target;
    this.#target = null;
    if (target === null) return false;
    this.#session?.seek(target);
    return true;
  }

  #togglePlay(): void {
    const session = this.#session;
    if (session?.isPlaying) session.pause();
    else session?.play();
  }

  #close(): void {
    const session = this.#session;
    if (!session || !this.dispatchEvent(new Event("close", { cancelable: true }))) return;
    if (isSession(session)) {
      session.dispose();
    } else {
      session.stop();
      if (this.#session === session) this.session = null;
    }
  }

  #onSliderDown(event: PointerEvent): void {
    if (event.button !== 0 || this.#held) return;
    this.#held = true;
    // The browser may report the release of a drag anywhere.
    window.addEventListener("pointerup", this.#release, true);
    window.addEventListener("pointercancel", this.#release, true);
  }

  readonly #release = (): void => {
    if (!this.#held) return;
    this.#held = false;
    window.removeEventListener("pointerup", this.#release, true);
    window.removeEventListener("pointercancel", this.#release, true);
    this.#seek();
    const resume = this.#resume;
    this.#resume = false;
    const session = this.#session;
    // At the end of a recording, play() would start it again.
    if (resume && session && (session.canFollow || session.elapsedMs < session.durationMs)) {
      session.play();
    }
    this.#update();
  };

  /** A drag, a click on the timeline, or a step by a screen reader. */
  #onSliderInput(): void {
    this.#target = this.#view.slider.valueAsNumber;
    if (this.#held && this.#session?.isPlaying) {
      this.#resume = true;
      this.#session.pause();
    }
    this.#update();
  }

  /** The browser's own steps depend on its engine, and not on the length of the session. */
  #onSliderKey(event: KeyboardEvent): void {
    const session = this.#session;
    if (!session || this.#held || event.altKey || event.ctrlKey || event.metaKey) return;
    const { durationMs } = session;
    const step = durationMs < 60_000 ? 1_000 : 5_000;
    const now = this.#target ?? session.elapsedMs;
    const targets: Record<string, number | undefined> = {
      ArrowLeft: now - step,
      ArrowDown: now - step,
      ArrowRight: now + step,
      ArrowUp: now + step,
      PageDown: now - step * 10,
      PageUp: now + step * 10,
      Home: 0,
      End: durationMs,
    };
    const target = targets[event.key];
    if (target !== undefined) {
      this.#target = Math.min(Math.max(0, target), durationMs);
      this.#update();
    } else if (event.key === " ") {
      if (!event.repeat) this.#togglePlay();
    } else {
      return;
    }
    event.preventDefault();
  }

  #onHover(event: PointerEvent | null): void {
    this.#hover = null;
    if (event) {
      const { left, width } = this.#view.rail.getBoundingClientRect();
      const at = Math.min(Math.max(0, (event.clientX - left) / width), 1);
      this.#hover = { at, reach: (4 / width) * COLUMNS };
    }
    this.#update();
  }

  #keepInput(): void {
    for (const type of KEPT_EVENTS) {
      this.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
    }
    this.addEventListener("keydown", (event) => this.#keys.add(event.code));
    this.addEventListener("keyup", (event) => {
      // The release of a key that went down in the scene still has to get there.
      if (this.#keys.delete(event.code)) event.stopPropagation();
    });
    this.addEventListener("focusout", () => this.#keys.clear());
  }

  /** Writes to the DOM only, and only what changed. `moved`: by the user, in this frame. */
  #render(moved = false): void {
    const session = this.#session;
    const { bar, play, playIcon, slider, rail, marks, time, live, speed } = this.#view;
    bar.hidden = !session;
    if (!session) return;
    const { canFollow, durationMs } = session;
    const isPlaying = session.isPlaying || this.#resume;

    if (!this.#held) this.#shownMs = durationMs;
    const shownMs = this.#shownMs;
    const elapsedMs = this.#held ? slider.valueAsNumber : session.elapsedMs;
    const ended = !isPlaying && !canFollow && durationMs > 0 && session.elapsedMs >= durationMs;

    const icon = isPlaying ? "pause" : ended ? "again" : "play";
    setAttribute(playIcon, "d", ICONS[icon]);
    const playLabel = { pause: "Pause", again: "Play again", play: "Play" }[icon];
    setAttribute(play, "aria-label", playLabel);
    setAttribute(play, "title", playLabel);

    rail.style.setProperty("--at", (shownMs > 0 ? elapsedMs / shownMs : 0).toFixed(5));
    for (const [kind, path] of this.#marks.draw(shownMs) ?? []) {
      marks.get(kind)!.setAttribute("d", path);
    }
    setText(time, `${clock(elapsedMs)} / ${clock(shownMs)}`);

    // A screen reader speaks every change of a slider that has the focus, so playback doesn't change it.
    if (moved || !isPlaying || !slider.matches(":focus-visible")) {
      if (!this.#held) {
        slider.max = String(shownMs);
        slider.value = String(elapsedMs);
      }
      const text = `${spokenTime(elapsedMs)} of ${spokenTime(shownMs)}`;
      setAttribute(slider, "aria-valuetext", text);
    }

    const following = session.mode === "follow";
    if (!canFollow && this.#root.activeElement === live) play.focus();
    live.hidden = !canFollow;
    live.toggleAttribute("data-following", following);
    setAttribute(live, "aria-label", following ? "Live, following" : "Go live");
    setAttribute(live, "title", following ? "Following live" : "Go live");

    speed.disabled = following; // it always runs at 1
    showSpeed(speed, session.speed);

    this.#renderTip();
  }

  #renderTip(): void {
    const { tip, tipTime, tipKinds } = this.#view;
    const hover = this.#hover;
    tip.hidden = !hover;
    if (!hover) return;
    tip.style.setProperty("--at", hover.at.toFixed(4));
    setText(tipTime, clock(hover.at * this.#shownMs));
    const near = this.#marks.near(hover.at * COLUMNS, hover.reach);
    for (const [kind, label] of tipKinds) label.hidden = !near.includes(kind);
  }
}
