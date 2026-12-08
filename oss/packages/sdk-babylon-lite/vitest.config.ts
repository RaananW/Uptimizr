import { defineConfig } from "vitest/config";

// `@babylonjs/lite` reads WebGPU bitmask globals at import time, which Node
// doesn't provide. The setup file stubs them so the engine can be imported in
// the Node test runner. See `src/__tests__/webgpu-globals.ts`.
export default defineConfig({
  test: {
    setupFiles: ["./src/__tests__/webgpu-globals.ts"],
    projects: [
      { extends: true, test: { name: "left-handed" } },
      {
        // Lite's handedness is fixed when it is resolved, so it takes a process of its own.
        extends: true,
        test: {
          name: "right-handed",
          include: ["src/__tests__/handedness.test.ts"],
          execArgv: ["--conditions=babylon-lite-rh"],
          env: { LITE_HANDEDNESS: "right" },
        },
      },
    ],
  },
});
