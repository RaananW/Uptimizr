import { describe, expect, it, vi } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import type { Transport } from "@uptimizr/sdk-core";
import { trackWebExport } from "../trackWebExport.js";

/** A transport that records every delivered event. */
function recordingTransport(): { transport: Transport; sent: AnyEvent[] } {
  const sent: AnyEvent[] = [];
  return {
    sent,
    transport: {
      send: async (batch) => {
        sent.push(...batch.events);
        return true;
      },
    },
  };
}

describe("trackWebExport", () => {
  it("runs beforeSend on captured errors, so they can be redacted", async () => {
    const { transport, sent } = recordingTransport();
    const { client } = trackWebExport({
      projectId: "p1",
      endpoint: "https://collect.example.com",
      name: "unity",
      frame: { handedness: "left", upAxis: "y", unitScale: 1 },
      bridgeGlobal: false,
      flushIntervalMs: 0,
      capture: { pointerMove: false, clicks: false, perf: false, errors: true },
      transport,
      beforeSend: (event) =>
        event.type === "runtime_error" ? { ...event, message: "[redacted]" } : event,
    });

    dispatchEvent(Object.assign(new Event("error"), { message: "user@example.com failed" }));
    await client.flush();

    const error = sent.find((event) => event.type === "runtime_error");
    expect(error).toMatchObject({ type: "runtime_error", message: "[redacted]" });
    await client.stop("manual");
  });

  it("keeps the engine's bridge across client.pause() and resume()", async () => {
    const { transport, sent } = recordingTransport();
    const canvas = document.createElement("canvas");
    const onSceneProxy = vi.fn();
    const { client, bridge } = trackWebExport({
      projectId: "p1",
      endpoint: "https://collect.example.com",
      name: "godot",
      frame: { handedness: "left", upAxis: "y", unitScale: 1 },
      canvas,
      flushIntervalMs: 0,
      pointerMoveThrottleMs: 0,
      onSceneProxy,
      capture: { perf: false },
      transport,
    });
    const globals = globalThis as unknown as Record<string, unknown>;
    // A shim that looks the bridge up once, as the Godot autoload does.
    const cached = globals.__uptimizr_godot__ as NonNullable<typeof bridge>;
    expect(cached).toBe(bridge);
    const move = () => canvas.dispatchEvent(new MouseEvent("pointermove"));

    cached.pushPose([1, 0, 0], [0, 0, 1], [0, 1, 0]);
    move();
    client.pause();
    cached.pushPose([99, 0, 0], [0, 0, 1], [0, 1, 0]);
    move();
    expect(globals.__uptimizr_godot__).toBe(cached);
    cached.setSceneProxy([]); // not an event: a scene registered meanwhile still counts
    expect(onSceneProxy).toHaveBeenCalledTimes(1);
    client.resume();
    cached.pushPose([2, 0, 0], [0, 0, 1], [0, 1, 0]);
    move();
    await client.stop("manual");

    expect(sent.flatMap((e) => (e.type === "camera_sample" ? [e.position[0]] : []))).toEqual([
      1, 2,
    ]);
    expect(sent.filter((e) => e.type === "pointer_move")).toHaveLength(2);
    expect(globals.__uptimizr_godot__).toBeUndefined();
  });
});
