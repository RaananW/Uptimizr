import { defineConfig } from "vitest/config";

// The overlay places a real canvas element next to the scene's canvas. jsdom has no layout and no
// 2D context, so the tests supply both; no GPU is involved.
export default defineConfig({
  test: {
    environment: "jsdom",
    projects: [
      { extends: true, test: { name: "default" } },
      {
        // Lite's handedness is fixed when it is resolved, so it takes a process of its own.
        extends: true,
        test: {
          name: "lite-right-handed",
          include: ["src/__tests__/babylonLiteProjector.test.ts"],
          execArgv: ["--conditions=babylon-lite-rh"],
          env: { LITE_HANDEDNESS: "right" },
        },
      },
    ],
  },
});
