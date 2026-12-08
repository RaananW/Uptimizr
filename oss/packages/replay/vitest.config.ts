import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: "default" } },
      {
        // Lite's handedness is fixed when it is resolved, so it takes a process of its own.
        extends: true,
        test: {
          name: "lite-right-handed",
          include: ["src/__tests__/babylonLiteHandedness.test.ts"],
          execArgv: ["--conditions=babylon-lite-rh"],
          env: { LITE_HANDEDNESS: "right" },
        },
      },
    ],
  },
});
