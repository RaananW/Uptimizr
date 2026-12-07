import { expect, it } from "vitest";

it("can be imported and called on a server", async () => {
  expect(typeof HTMLElement).toBe("undefined");
  const { defineReplayControls } = await import("../controls/index.js");
  expect(() => defineReplayControls()).not.toThrow();
});
