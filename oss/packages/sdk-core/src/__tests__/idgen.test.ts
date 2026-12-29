import { afterEach, describe, expect, it, vi } from "vitest";
import { randomId } from "../idgen.js";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("randomId", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses crypto.randomUUID when the context has it", () => {
    vi.stubGlobal("crypto", { randomUUID: () => "from-random-uuid" });
    expect(randomId()).toBe("from-random-uuid");
  });

  it("builds a v4 UUID from getRandomValues on an insecure page without randomUUID", () => {
    const real = globalThis.crypto;
    const getRandomValues = vi.fn((bytes: Uint8Array<ArrayBuffer>) => real.getRandomValues(bytes));
    vi.stubGlobal("crypto", { getRandomValues });
    const id = randomId();
    expect(id).toMatch(UUID_V4);
    expect(getRandomValues).toHaveBeenCalledOnce();
    expect(randomId()).not.toBe(id);
  });

  it("still returns an id where there is no Web Crypto at all", () => {
    vi.stubGlobal("crypto", undefined);
    expect(randomId()).toMatch(/^[0-9a-z]+-[0-9a-z]+$/);
  });
});
