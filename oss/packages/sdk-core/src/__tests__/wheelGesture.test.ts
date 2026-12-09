import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWheelGestureBracket, WHEEL_GESTURE_IDLE_MS } from "../wheelGesture.js";

/** A fake camera whose "sample" is a number the test moves, and a manual clock. */
function setup() {
  let camera = 0;
  let clock = 1_000;
  const closed: Array<{ start: number; end: number; durationMs: number }> = [];
  const bracket = createWheelGestureBracket<number>({
    read: () => camera,
    now: () => clock,
    close: (start, end, durationMs) => closed.push({ start, end, durationMs }),
  });
  return {
    bracket,
    closed,
    moveCamera: (to: number) => {
      camera = to;
    },
    advance: (ms: number) => {
      clock += ms;
      vi.advanceTimersByTime(ms);
    },
  };
}

describe("createWheelGestureBracket", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports one bracket for a burst, closed after the idle gap", () => {
    const { bracket, closed, moveCamera, advance } = setup();
    bracket.wheel(); // start snapshot: camera at 0
    moveCamera(1);
    advance(50);
    bracket.wheel();
    moveCamera(2);
    advance(50);
    bracket.wheel();
    moveCamera(3);
    expect(bracket.open).toBe(true);

    advance(WHEEL_GESTURE_IDLE_MS - 1);
    expect(closed).toEqual([]);
    advance(1);
    expect(closed).toEqual([{ start: 0, end: 3, durationMs: 100 }]);
    expect(bracket.open).toBe(false);
  });

  it("reports a single wheel event as a zero-length bracket", () => {
    const { bracket, closed, moveCamera, advance } = setup();
    bracket.wheel();
    moveCamera(5);
    advance(WHEEL_GESTURE_IDLE_MS);
    expect(closed).toEqual([{ start: 0, end: 5, durationMs: 0 }]);
  });

  it("starts a new bracket after the idle gap", () => {
    const { bracket, closed, moveCamera, advance } = setup();
    bracket.wheel();
    moveCamera(1);
    advance(WHEEL_GESTURE_IDLE_MS);
    bracket.wheel();
    moveCamera(2);
    advance(WHEEL_GESTURE_IDLE_MS);
    expect(closed).toEqual([
      { start: 0, end: 1, durationMs: 0 },
      { start: 1, end: 2, durationMs: 0 },
    ]);
  });

  it("flush closes the open bracket at once and the idle timer then does nothing", () => {
    const { bracket, closed, moveCamera, advance } = setup();
    bracket.wheel();
    moveCamera(4);
    bracket.flush();
    expect(closed).toEqual([{ start: 0, end: 4, durationMs: 0 }]);
    advance(WHEEL_GESTURE_IDLE_MS * 2);
    expect(closed).toHaveLength(1);
    bracket.flush(); // nothing open: no report
    expect(closed).toHaveLength(1);
  });

  it("cancel drops the open bracket without reporting it", () => {
    const { bracket, closed, moveCamera, advance } = setup();
    bracket.wheel();
    moveCamera(4);
    bracket.cancel();
    advance(WHEEL_GESTURE_IDLE_MS * 2);
    expect(closed).toEqual([]);
    expect(bracket.open).toBe(false);
  });
});
