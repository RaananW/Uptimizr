import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { AnyEvent } from "@uptimizr/schema";
import { BoxGeometry, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene } from "three";

// `@uptimizr/three` is not stubbed here: this package has no capture code of its own, so
// what matters is that a throwing pick is handled in the connector it hands over to.
const h = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock("@react-three/fiber", () => ({
  useThree: (selector?: (s: typeof h.state) => unknown) => (selector ? selector(h.state) : h.state),
}));

import { useUptimizr } from "../useUptimizr.js";

describe("useUptimizr when a pick throws", () => {
  const thrown = new Error("raycast failed");
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    warn.mockRestore();
  });

  it("sends the click and the camera pose without a hit", async () => {
    const canvas = document.createElement("canvas");
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const camera = new PerspectiveCamera(60, 4 / 3, 0.1, 100);
    camera.position.z = 5;
    camera.updateMatrixWorld();
    // In JSX: `<mesh raycast={…}>`, which three calls for every pick.
    const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
    mesh.raycast = () => {
      throw thrown;
    };
    h.state = {
      camera,
      scene: new Scene().add(mesh),
      gl: { domElement: canvas, info: { render: { frame: 0 } }, getContext: () => null },
    };

    const events: AnyEvent[] = [];
    const { unmount } = renderHook(() =>
      useUptimizr({
        projectId: "proj_demo",
        endpoint: "http://localhost:4318",
        capture: { perf: false, gaze: true },
        gaze: {
          probe: () => {
            throw thrown;
          },
        },
        transport: {
          send: (batch) => {
            events.push(...batch.events);
            return Promise.resolve(true);
          },
        },
      }),
    );
    canvas.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300 }));
    unmount();

    await vi.waitFor(() => expect(events.some((e) => e.type === "session_end")).toBe(true));
    const click = events.filter((e) => e.type === "pointer_click");
    expect(click).toMatchObject([{ screen: [0.5, 0.5] }]);
    expect(click[0]).not.toHaveProperty("hitMesh");
    expect(events.some((e) => e.type === "camera_sample")).toBe(true);
    expect(warn.mock.calls).toEqual([
      [expect.stringMatching(/^\[uptimizr\] a pick failed/), thrown],
    ]);
  });
});
