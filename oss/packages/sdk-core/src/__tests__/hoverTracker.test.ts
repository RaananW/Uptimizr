import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InputSource } from "@uptimizr/schema";
import { createHoverTracker } from "../hoverTracker.js";
import type { HoverEpisode, HoverPick } from "../hoverTracker.js";
import { createPickGuard, PICK_FAILED } from "../pickGuard.js";

describe("createPickGuard", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it("returns what the pick returned, also when that is nothing", () => {
    const guard = createPickGuard();
    expect(guard.run(() => "Cube")).toBe("Cube");
    expect(guard.run(() => undefined)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it("tells a failure from a miss, and logs only the first, with the error", () => {
    const guard = createPickGuard();
    const first = new Error("first");
    for (const error of [first, new Error("second")]) {
      const picked = guard.run(() => {
        throw error;
      });
      expect(picked).toBe(PICK_FAILED);
    }
    expect(guard.run(() => "Cube")).toBe("Cube");
    expect(warn.mock.calls).toEqual([
      [expect.stringMatching(/^\[uptimizr\] a pick failed/), first],
    ]);
  });
});

describe("createHoverTracker", () => {
  const on = (mesh?: string, uv?: [number, number]): HoverPick => ({ mesh, uv });

  function start(meshes?: ReadonlySet<string>) {
    const clock = { value: 1000 };
    const reported: HoverEpisode[] = [];
    /** What the pick of a waiting move finds. */
    const next: { pick: HoverPick | typeof PICK_FAILED } = { pick: on() };
    const pick = vi.fn((_move: string) => next.pick);
    const tracker = createHoverTracker<string>({
      now: () => clock.value,
      minDwellMs: 500,
      pickIntervalMs: 100,
      meshes,
      pick,
      report: (episode) => reported.push(episode),
    });
    return {
      tracker,
      reported,
      next,
      pick,
      /** A move at `at` that is picked right away. */
      move(at: number, found: HoverPick | typeof PICK_FAILED, source: InputSource = "mouse") {
        clock.value = at;
        tracker.moved(at, "move", source, found);
      },
      /** A move at `at` that waits for its pick. */
      wait(at: number) {
        clock.value = at;
        tracker.defer(at, "waiting move", "mouse");
      },
      /** A press at `at`, whose pick also settles an open move, as on three.js. */
      press(at: number, found: HoverPick | typeof PICK_FAILED) {
        clock.value = at;
        tracker.settle(found);
        tracker.acted(found);
      },
      /** A frame at `at`. */
      frame(at: number) {
        clock.value = at;
        if (tracker.isDue()) tracker.resolve();
      },
      stop(at: number) {
        clock.value = at;
        tracker.stop();
        return reported;
      },
    };
  }

  it("reports a hover once the pointer leaves, with its source and latest uv", () => {
    const h = start();
    h.move(1000, on("Cube", [0.1, 0.1]));
    h.move(1400, on("Cube", [0.2, 0.2]));
    h.move(1500, on("Cube"));
    h.move(1800, on());
    expect(h.reported).toEqual([{ mesh: "Cube", dwellMs: 800, source: "mouse", uv: [0.2, 0.2] }]);
  });

  it("leaves out short hovers, meshes that are not listed and ones that were clicked", () => {
    const h = start(new Set(["Cube"]));
    h.move(1000, on("Cube"));
    h.move(1499, on("Wall"));
    h.move(3000, on("Cube"));
    h.press(3100, on("Cube"));
    expect(h.stop(5000)).toEqual([]);
  });

  it("times a waiting move from the move, and picks it once", () => {
    const h = start();
    h.move(1000, on());
    h.wait(1001);
    expect(h.tracker.isWaiting()).toBe(true);
    h.frame(1050); // too early
    expect(h.pick).not.toHaveBeenCalled();
    h.next.pick = on("Cube");
    h.frame(1100);
    h.frame(1200);
    expect(h.pick.mock.calls).toEqual([["waiting move"]]);
    expect(h.tracker.isWaiting()).toBe(false);
    expect(h.stop(1601)).toMatchObject([{ mesh: "Cube", dwellMs: 600 }]);
  });

  it("ends the hover at a move that still waits on stop", () => {
    const h = start();
    h.move(1000, on("Cube"));
    h.wait(1600);
    expect(h.stop(9000)).toMatchObject([{ mesh: "Cube", dwellMs: 600 }]);
  });

  describe("when a pick failed", () => {
    it("leaves out the hover it interrupts, on stop and on another mesh", () => {
      const h = start();
      h.move(1000, on("Cube"));
      h.move(2000, PICK_FAILED);
      h.move(62_000, on("Sphere"));
      expect(h.stop(63_000)).toMatchObject([{ mesh: "Sphere", dwellMs: 1000 }]);

      const stopped = start();
      stopped.move(1000, on("Cube"));
      stopped.move(2000, PICK_FAILED);
      expect(stopped.stop(3000)).toEqual([]);
    });

    it("counts from the first pick that works again on the same mesh", () => {
      const h = start();
      h.move(1000, on("Cube"));
      h.move(2000, PICK_FAILED);
      h.move(32_000, PICK_FAILED);
      h.move(62_000, on("Cube"));
      expect(h.stop(63_000)).toMatchObject([{ mesh: "Cube", dwellMs: 1000 }]);
    });

    it("does not pick the same move again, and keeps to the interval", () => {
      const h = start();
      h.next.pick = PICK_FAILED;
      h.wait(1000);
      h.frame(1000);
      expect(h.tracker.isDue()).toBe(false);
      for (let at = 1100; at < 2000; at += 100) h.frame(at);
      h.tracker.resolveOverdue();
      expect(h.pick).toHaveBeenCalledTimes(1);
    });

    it("lets a press settle the move", () => {
      const h = start();
      h.move(1000, on("Sphere"));
      h.move(1800, PICK_FAILED);
      h.press(1850, on("Cube"));
      // The sphere's hover ends when the pointer left it; the cube was acted on.
      expect(h.stop(3000)).toMatchObject([{ mesh: "Sphere", dwellMs: 800 }]);
    });

    it("does not let a tap settle a move by touch, because a finger lands somewhere new", () => {
      const h = start();
      h.move(1000, on("Sphere"), "touch");
      h.move(1800, PICK_FAILED, "touch");
      h.press(4000, on("Cube"));
      h.move(4100, on("Cube"), "touch");
      expect(h.reported).toEqual([]); // nobody knows when the finger left the sphere
      expect(h.stop(4900)).toMatchObject([{ mesh: "Cube", dwellMs: 800 }]);
    });

    it("leaves out the hover when only the last of two failed moves is settled", () => {
      const h = start();
      h.move(1000, on("Cube"));
      h.move(2000, PICK_FAILED);
      h.move(3000, PICK_FAILED);
      h.press(3000, on("Sphere"));
      expect(h.stop(4000)).toEqual([]);
    });

    it("counts a failed press as an action on the hovered mesh", () => {
      const h = start();
      h.move(1000, on("Cube"));
      h.press(1500, PICK_FAILED);
      expect(h.stop(3000)).toEqual([]);
    });

    it("counts a failed press as an action on the mesh its waiting move lands on", () => {
      const h = start();
      h.move(1000, on());
      h.wait(1050);
      h.press(1050, PICK_FAILED);
      h.next.pick = on("Cube");
      h.frame(1100);
      expect(h.pick).toHaveBeenCalledTimes(1);
      expect(h.stop(3000)).toEqual([]);
    });

    it("does not count a failed press as an action on a mesh reached after it", () => {
      const h = start();
      h.move(1000, on());
      h.press(1000, PICK_FAILED);
      h.move(1300, on("Cube"));
      expect(h.stop(2300)).toMatchObject([{ mesh: "Cube", dwellMs: 1000 }]);
    });

    it("reports a later hover as usual", () => {
      const h = start();
      h.move(1000, PICK_FAILED);
      h.move(1300, on());
      h.move(1600, on("Cube"));
      expect(h.stop(2400)).toMatchObject([{ mesh: "Cube", dwellMs: 800 }]);
    });
  });
});
