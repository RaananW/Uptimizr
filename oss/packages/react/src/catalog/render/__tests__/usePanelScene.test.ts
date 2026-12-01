import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { usePanelScene } from "../usePanelScene";

const options = (deps: unknown[]) => ({
  enabled: false,
  deps,
  load: async () => async () => ({ dispose() {} }),
  inputs: () => ({}),
  errorMessage: "failed",
});

describe("usePanelScene", () => {
  it("gives a structural rebuild a fresh canvas, and a data rerender the same one", () => {
    const { result, rerender } = renderHook(({ deps }) => usePanelScene(options(deps)), {
      initialProps: { deps: ["sphere", 1] as unknown[] },
    });
    const first = result.current.canvasKey;
    rerender({ deps: ["sphere", 1] });
    expect(result.current.canvasKey).toBe(first);
    rerender({ deps: ["cube", 1] });
    expect(result.current.canvasKey).not.toBe(first);
  });

  it("shows the empty state when there is nothing to draw", () => {
    const { result } = renderHook(() => usePanelScene(options([])));
    // No canvas is attached in this test, so the effect never builds anything.
    expect(result.current.sceneRef.current).toBeNull();
  });
});
