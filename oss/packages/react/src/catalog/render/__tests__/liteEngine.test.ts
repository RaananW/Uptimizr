import { beforeEach, describe, expect, it, vi } from "vitest";

const lite = vi.hoisted(() => ({
  createEngine: vi.fn(),
  createSurface: vi.fn(),
  disposeEngine: vi.fn(),
  disposeSurface: vi.fn(),
}));
vi.mock("@babylonjs/lite", () => lite);

import { acquireLiteSurface } from "../liteEngine";

const canvas = () => document.createElement("canvas");

describe("acquireLiteSurface", () => {
  beforeEach(() => {
    for (const fn of Object.values(lite)) fn.mockReset();
    lite.createEngine.mockImplementation(async () => ({ id: "engine" }));
    lite.createSurface.mockImplementation((_engine: unknown, c: HTMLCanvasElement) => ({
      canvas: c,
    }));
  });

  it("shares one engine between panels and gives each its own surface", async () => {
    const a = canvas();
    const b = canvas();
    const [first, second] = await Promise.all([acquireLiteSurface(a), acquireLiteSurface(b)]);
    expect(lite.createEngine).toHaveBeenCalledTimes(1);
    expect(first.engine).toBe(second.engine);
    expect(lite.createSurface.mock.calls.map((c) => c[1])).toEqual([a, b]);
    first.release();
    second.release();
  });

  it("disposes the engine when the last panel releases its surface", async () => {
    const first = await acquireLiteSurface(canvas());
    const second = await acquireLiteSurface(canvas());
    first.release();
    first.release(); // idempotent
    await Promise.resolve();
    expect(lite.disposeSurface).toHaveBeenCalledTimes(1);
    expect(lite.disposeEngine).not.toHaveBeenCalled();
    second.release();
    await vi.waitFor(() => expect(lite.disposeEngine).toHaveBeenCalledTimes(1));

    // A later panel starts a fresh engine.
    const third = await acquireLiteSurface(canvas());
    expect(lite.createEngine).toHaveBeenCalledTimes(2);
    third.release();
  });

  it("rejects when WebGPU can't start, and lets the next panel retry", async () => {
    lite.createEngine.mockRejectedValueOnce(new Error("WebGPU adapter not available"));
    await expect(acquireLiteSurface(canvas())).rejects.toThrow("adapter");
    const lease = await acquireLiteSurface(canvas());
    expect(lite.createEngine).toHaveBeenCalledTimes(2);
    lease.release();
  });
});
