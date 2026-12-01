import { afterEach, describe, expect, it, vi } from "vitest";
import { detectRenderBackend, resetRenderBackendForTests } from "../backend";

const setGpu = (gpu: unknown) =>
  Object.defineProperty(globalThis.navigator, "gpu", { value: gpu, configurable: true });

afterEach(() => {
  resetRenderBackendForTests();
  globalThis.__UPTIMIZR_RENDERER__ = undefined;
  setGpu(undefined);
});

describe("detectRenderBackend", () => {
  it("falls back to core without WebGPU", async () => {
    setGpu(undefined);
    expect(await detectRenderBackend()).toBe("core");
  });

  it("uses Lite when an adapter is available", async () => {
    setGpu({ requestAdapter: () => Promise.resolve({}) });
    expect(await detectRenderBackend()).toBe("lite");
  });

  it("falls back to core when no adapter is returned or the probe throws", async () => {
    setGpu({ requestAdapter: () => Promise.resolve(null) });
    expect(await detectRenderBackend()).toBe("core");
    resetRenderBackendForTests();
    setGpu({ requestAdapter: () => Promise.reject(new Error("blocked")) });
    expect(await detectRenderBackend()).toBe("core");
  });

  it("probes the adapter once per page", async () => {
    const requestAdapter = vi.fn(() => Promise.resolve({}));
    setGpu({ requestAdapter });
    await Promise.all([detectRenderBackend(), detectRenderBackend()]);
    expect(requestAdapter).toHaveBeenCalledTimes(1);
  });

  it("honors the global override", async () => {
    setGpu({ requestAdapter: () => Promise.resolve({}) });
    globalThis.__UPTIMIZR_RENDERER__ = "core";
    expect(await detectRenderBackend()).toBe("core");
  });
});
