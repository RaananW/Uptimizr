// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { ReplayControlsElement } from "../controls/element.js";
import { createReplayControls, defineReplayControls } from "../controls/index.js";
import { ReplayPlayer } from "../player.js";
import { createReplaySession, type ReplaySession, type ReplaySessionOptions } from "../session.js";
import type { ReplaySource } from "../source/types.js";
import type { ReplayController } from "../types.js";

const BASE = 1_000_000;
const at = (ms: number, type = "camera_sample", fields: object = {}): AnyEvent =>
  ({ type, sessionId: "s", projectId: "p", ts: BASE + ms, ...fields }) as AnyEvent;

/** A camera sample per second. */
const seconds = (from: number, to: number): AnyEvent[] =>
  Array.from({ length: to - from + 1 }, (_, i) => at((from + i) * 1000));

const frames = (count = 1): Promise<unknown> => vi.advanceTimersByTimeAsync(count * 16);

async function open(
  events: AnyEvent[],
  options: Partial<ReplaySessionOptions> = {},
): Promise<{ replay: ReplaySession; deliver: (events: AnyEvent[]) => void }> {
  let deliver: (events: AnyEvent[]) => void = () => {};
  const source: ReplaySource = {
    async *backfill() {
      yield* events;
    },
    isLive: async () => true,
    follow(onEvents) {
      deliver = onEvents;
      return () => {};
    },
  };
  const driver = { apply() {}, reset() {} };
  const replay = await createReplaySession({ driver, source, onWarning() {}, ...options });
  return { replay, deliver: (batch) => deliver(batch) };
}

/** The controls on the page, with their parts and what they show. */
function show(session?: ReplayController) {
  const controls = createReplayControls(session);
  document.body.append(controls);
  const part = <T extends HTMLElement>(name: string): T =>
    controls.shadowRoot!.querySelector<T>(`[part="${name}"]`)!;
  const slider = part<HTMLInputElement>("scrubber");
  return {
    controls,
    slider,
    part,
    time: () => part("time").textContent,
    label: (name: string) => part(name).getAttribute("aria-label"),
    path: (kind: string) =>
      controls.shadowRoot!.querySelector(`path.${kind}`)!.getAttribute("d") ?? "",
    /** Where the thumb is drawn, from 0 to 1. */
    thumb: () => {
      const rail = controls.shadowRoot!.querySelector<HTMLElement>(".rail")!;
      return Number(rail.style.getPropertyValue("--at"));
    },
    press: () =>
      slider.dispatchEvent(
        new PointerEvent("pointerdown", { button: 0, bubbles: true, composed: true }),
      ),
    drag: (ms: number) => {
      slider.value = String(ms);
      slider.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    },
    release: () => window.dispatchEvent(new PointerEvent("pointerup")),
    key: (key: string, target: HTMLElement = slider) => {
      const init = { key, code: key, bubbles: true, composed: true, cancelable: true };
      return target.dispatchEvent(new KeyboardEvent("keydown", init));
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  document.body.replaceChildren();
  expect(vi.getTimerCount(), "frames left behind").toBe(0);
  vi.useRealTimers();
});

describe("the element", () => {
  it("can be registered twice", () => {
    defineReplayControls();
    expect(() => defineReplayControls()).not.toThrow();
  });

  it("shows nothing without a session", async () => {
    const { controls, part } = show();
    expect(controls.session).toBeNull();
    expect(part("bar").hidden).toBe(true);
    const { replay } = await open(seconds(0, 5));
    controls.session = replay;
    expect(part("bar").hidden).toBe(false);
    replay.dispose();
  });

  it("takes a session that was set before the element was registered", async () => {
    const { replay } = await open(seconds(0, 5));
    class Late extends ReplayControlsElement {} // a name of its own, because the real one is taken
    const early = document.createElement("late-controls") as HTMLElement & { session: unknown };
    early.session = replay;
    document.body.append(early);
    customElements.define("late-controls", Late);
    expect(early.session).toBe(replay);
    expect(Object.hasOwn(early, "session")).toBe(false);
    await frames();
    expect(early.shadowRoot!.querySelector<HTMLElement>("[part=bar]")!.hidden).toBe(false);
    replay.dispose();
  });
});

describe("a recorded session", () => {
  it("shows the time, and plays, pauses and plays again", async () => {
    const { replay } = await open(seconds(0, 65));
    const { time, label, part, thumb, slider } = show(replay);
    expect(time()).toBe("0:00 / 1:05");
    expect(label("play")).toBe("Pause");
    expect(part("live").hidden).toBe(true);

    await frames(126); // 2 s
    expect(time()).toBe("0:02 / 1:05");
    expect(thumb()).toBeCloseTo(2 / 65, 2);
    expect(slider.getAttribute("aria-valuetext")).toBe("2 seconds of 1 minute 5 seconds");

    part("play").click();
    await frames();
    expect(replay.isPlaying).toBe(false);
    expect(label("play")).toBe("Play");

    replay.seek(65_000);
    await frames();
    expect(label("play")).toBe("Play again");
    part("play").click();
    await frames(2);
    expect(replay.isPlaying).toBe(true);
    expect(time()).toBe("0:00 / 1:05");
    replay.dispose();
  });

  it("shows that the host paused", async () => {
    const { replay } = await open(seconds(0, 5));
    const { label } = show(replay);
    replay.pause();
    await frames();
    expect(label("play")).toBe("Play");
    replay.dispose();
  });

  it("marks events, and sets the speed", async () => {
    const { replay } = await open([...seconds(0, 10), at(2000, "custom", { name: "buy" })]);
    const { path, part } = show(replay);
    expect(path("custom")).toBe("M200 0.3V1");
    const speed = part<HTMLSelectElement>("speed");
    speed.value = "4";
    speed.dispatchEvent(new Event("change", { bubbles: true }));
    expect(replay.speed).toBe(4);
    replay.setSpeed(3);
    await frames(2);
    expect(speed.value).toBe("3");
    expect([...speed.options].map((o) => o.value)).toEqual(["0.5", "1", "2", "3", "4", "8"]);
    replay.dispose();
  });

  it("works with a bare player", async () => {
    const reset = vi.fn();
    const player = new ReplayPlayer(seconds(0, 5), { apply() {}, reset });
    const { controls, part } = show(player);
    part("play").click();
    expect(player.isPlaying).toBe(true);
    part("close").click();
    expect(player.isPlaying).toBe(false);
    expect(reset).toHaveBeenCalled();
    expect(controls.session).toBeNull();
  });
});

describe("seeking", () => {
  it("drags with one seek per frame, and goes on playing afterwards", async () => {
    const { replay } = await open(seconds(0, 60));
    const seek = vi.spyOn(replay, "seek");
    const { press, drag, release, time, thumb, label } = show(replay);
    press();
    for (const ms of [10_000, 20_000, 30_000]) drag(ms);
    expect(seek).not.toHaveBeenCalled();
    await frames();
    expect(seek.mock.calls).toEqual([[30_000]]);
    expect(replay.isPlaying).toBe(false);
    expect(label("play")).toBe("Pause"); // what it will do again in a moment

    await frames(60); // holding still
    expect(time()).toBe("0:30 / 1:00");
    expect(thumb()).toBe(0.5);

    drag(15_000);
    release();
    expect(seek).toHaveBeenLastCalledWith(15_000);
    expect(replay.isPlaying).toBe(true);
    await frames(70);
    expect(time()).toBe("0:16 / 1:00");
    expect(seek).toHaveBeenCalledTimes(2);
    replay.dispose();
  });

  it("stays paused after a drag if it was paused", async () => {
    const { replay } = await open(seconds(0, 60));
    replay.pause();
    const { press, drag, release } = show(replay);
    press();
    drag(10_000);
    release();
    expect(replay).toMatchObject({ isPlaying: false, elapsedMs: 10_000 });
    replay.dispose();
  });

  it("doesn't start again when dragged to the end", async () => {
    const { replay } = await open(seconds(0, 60));
    const { press, drag, release, label } = show(replay);
    press();
    drag(60_000);
    release();
    await frames(2);
    expect(replay).toMatchObject({ isPlaying: false, elapsedMs: 60_000 });
    expect(label("play")).toBe("Play again");
    replay.dispose();
  });

  it("doesn't let playback move the thumb while the pointer is down", async () => {
    const { replay } = await open(seconds(0, 10));
    const { press, release, slider, thumb } = show(replay);
    await frames(2);
    const held = slider.value;
    press();
    await frames(120);
    expect(slider.value).toBe(held);
    release();
    await frames();
    expect(thumb()).toBeGreaterThan(0.15);
    replay.dispose();
  });

  it("moves with the keyboard, by steps that suit the length", async () => {
    const { replay } = await open(seconds(0, 120));
    replay.pause();
    const { key, slider } = show(replay);
    const positions: number[] = [];
    for (const k of ["PageUp", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "ArrowLeft", "End"]) {
      expect(key(k)).toBe(false); // the browser's own step is prevented
      await frames();
      positions.push(replay.elapsedMs / 1000);
    }
    expect(positions).toEqual([50, 55, 60, 55, 0, 0, 120]);
    expect(slider.getAttribute("aria-valuetext")).toBe("2 minutes of 2 minutes");
    replay.seek(60_000);
    key("ArrowLeft");
    key("ArrowLeft"); // a repeat within one frame counts too
    await frames();
    expect(replay.elapsedMs).toBe(50_000);
    key(" ");
    expect(replay.isPlaying).toBe(true);
    expect(key("Tab")).toBe(true);
    replay.dispose();
  });

  it("changes the slider that has the keyboard focus only when the user moves it", async () => {
    const { replay } = await open(seconds(0, 60));
    const { slider, key, time } = show(replay);
    slider.focus();
    vi.spyOn(slider, "matches").mockImplementation((selector) => selector === ":focus-visible");
    await frames(190); // 3 s
    expect(time()).toBe("0:03 / 1:00");
    expect(slider.getAttribute("aria-valuetext")).toBe("0 seconds of 1 minute");
    key("ArrowRight");
    await frames();
    expect(slider.getAttribute("aria-valuetext")).toBe("8 seconds of 1 minute");
    replay.dispose();
    vi.clearAllTimers(); // jsdom starts one of its own for a focused input
  });
});

describe("a live session", () => {
  const live = { live: true, liveDelayMs: 2000 } as const;

  it("shows whether it follows, returns to live and loses the button at the end", async () => {
    const { replay, deliver } = await open(seconds(0, 10), live);
    const { part, label, time } = show(replay);
    const button = part("live");
    expect(button.hidden).toBe(false);
    expect(label("live")).toBe("Live, following");
    expect(part<HTMLSelectElement>("speed").disabled).toBe(true);

    part("play").click();
    await frames();
    expect(label("live")).toBe("Go live");
    expect(part<HTMLSelectElement>("speed").disabled).toBe(false);

    button.focus();
    button.click();
    await frames();
    expect(replay.mode).toBe("follow");
    expect(label("live")).toBe("Live, following");

    deliver([at(11_000, "session_end")]);
    await frames(250);
    expect(time()).toBe("0:11 / 0:11");
    expect(button.hidden).toBe(true);
    expect(part("bar").getRootNode()).toHaveProperty("activeElement", part("play"));
    replay.dispose();
  });

  it("marks what arrives, without reading the session again", async () => {
    const { replay, deliver } = await open(seconds(0, 10), live);
    const { path, time } = show(replay);
    const read = vi.spyOn(replay, "events", "get");
    deliver([at(15_000, "custom"), ...seconds(11, 20)]);
    await frames();
    expect(path("custom")).toBe("M750 0.3V1");
    expect(time()).toMatch(/ \/ 0:20$/);
    expect(read).not.toHaveBeenCalled();
    replay.dispose();
  });

  it("starts empty", async () => {
    const { replay, deliver } = await open([], live);
    const { path, time, thumb } = show(replay);
    expect([time(), thumb()]).toEqual(["0:00 / 0:00", 0]);
    deliver([at(0), at(1000, "pointer_click"), at(4000)]);
    await frames();
    expect(path("interaction")).toBe("M250 0.3V1");
    replay.dispose();
  });

  it("keeps the scale while the thumb is held", async () => {
    const { replay, deliver } = await open(seconds(0, 10), live);
    const { press, drag, release, thumb, path, time } = show(replay);
    press();
    drag(5000);
    deliver([at(20_000, "custom")]);
    await frames();
    expect([thumb(), time(), path("custom")]).toEqual([0.5, "0:05 / 0:10", "M1000 0.3V1"]);
    release();
    await frames();
    expect(thumb()).toBeCloseTo(0.25, 2);
    expect(replay).toMatchObject({ mode: "review", isPlaying: true });
    replay.dispose();
  });
});

describe("closing", () => {
  it("disposes the session and disappears", async () => {
    const { replay } = await open(seconds(0, 5));
    const { controls, part } = show(replay);
    const ended = vi.fn();
    replay.on("dispose", ended);
    part("close").click();
    expect(replay.isDisposed).toBe(true);
    expect(ended).toHaveBeenCalledOnce();
    expect(controls.session).toBeNull();
    expect(part("bar").hidden).toBe(true);
  });

  it("leaves the session alone when the host prevents it", async () => {
    const { replay } = await open(seconds(0, 5));
    const { controls, part } = show(replay);
    const onClose = vi.fn((event: Event) => event.preventDefault());
    controls.addEventListener("close", onClose);
    part("close").click();
    expect(onClose).toHaveBeenCalledOnce();
    expect(replay.isDisposed).toBe(false);
    expect(controls.session).toBe(replay);
    replay.dispose();
  });
});

describe("lifetime", () => {
  /** Counts the listeners on a session. */
  function countListeners(replay: ReplaySession): () => number {
    let count = 0;
    const on = replay.on.bind(replay) as (type: string, cb: () => void) => () => void;
    vi.spyOn(replay, "on").mockImplementation(((type: string, cb: () => void) => {
      const off = on(type, cb);
      count += 1;
      return () => {
        count -= 1;
        off();
      };
    }) as typeof replay.on);
    return () => count;
  }

  it("lets go of a session that is replaced, and of one disposed elsewhere", async () => {
    const [{ replay: a }, { replay: b }] = [await open(seconds(0, 5)), await open(seconds(0, 9))];
    const [onA, onB] = [countListeners(a), countListeners(b)];
    const { controls, time } = show(a);
    expect(onA()).toBeGreaterThan(0);
    controls.session = b;
    expect(onA()).toBe(0);
    expect(time()).toBe("0:00 / 0:09");
    a.seek(3000);
    await frames();
    expect(time()).toBe("0:00 / 0:09");
    b.dispose();
    expect(onB()).toBe(0);
    expect(controls.session).toBeNull();
    a.dispose();
  });

  it("listens only while it is on the page, and catches up when it is back", async () => {
    const { replay } = await open(seconds(0, 10));
    const listeners = countListeners(replay);
    const { controls, time, path } = show(replay);
    const count = listeners();
    controls.remove();
    expect(listeners()).toBe(0);
    replay.pause();
    replay.append([at(20_000, "custom")]);
    replay.seek(4000);
    document.body.append(controls);
    expect(listeners()).toBe(count);
    expect(time()).toBe("0:04 / 0:20");
    expect(path("custom")).toBe("M1000 0.3V1");

    controls.remove();
    replay.dispose();
    document.body.append(controls);
    expect(controls.session).toBeNull();
  });

  it("doesn't leave the session paused when it is removed during a drag", async () => {
    const { replay } = await open(seconds(0, 10));
    const { controls, press, drag } = show(replay);
    press();
    drag(5000);
    expect(replay.isPlaying).toBe(false);
    controls.remove();
    expect(replay).toMatchObject({ isPlaying: true, elapsedMs: 5000 });
    replay.dispose();
  });

  it("shows nothing for a session that is already disposed", async () => {
    const { replay } = await open(seconds(0, 5));
    replay.dispose();
    const { controls, part } = show(replay);
    expect(controls.session).toBeNull();
    expect(part("bar").hidden).toBe(true);
  });
});

describe("the scene behind it", () => {
  it("gets no input that starts in the controls, but the end of what started in the scene", async () => {
    const { replay } = await open(seconds(0, 5));
    const { part } = show(replay);
    const seen: string[] = [];
    const types = ["pointerdown", "click", "wheel", "keydown", "keyup", "pointerup"];
    const log = (event: Event): number => seen.push(event.type);
    for (const type of types) window.addEventListener(type, log);
    const init = { bubbles: true, composed: true, code: "KeyW" };
    const play = part("play");
    for (const type of ["pointerdown", "click", "wheel"]) {
      play.dispatchEvent(new Event(type, init));
    }
    play.dispatchEvent(new KeyboardEvent("keydown", init));
    play.dispatchEvent(new KeyboardEvent("keyup", init));
    expect(seen).toEqual([]);
    play.dispatchEvent(new KeyboardEvent("keyup", init)); // of a key pressed in the scene
    play.dispatchEvent(new Event("pointerup", init));
    expect(seen).toEqual(["keyup", "pointerup"]);
    for (const type of types) window.removeEventListener(type, log);
    replay.dispose();
  });
});
