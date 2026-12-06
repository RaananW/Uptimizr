import { defineConfig } from "vitest/config";

// The overlay places a real canvas element next to the scene's canvas. jsdom has no layout and no
// 2D context, so the tests supply both; no GPU is involved.
export default defineConfig({
  test: { environment: "jsdom" },
});
