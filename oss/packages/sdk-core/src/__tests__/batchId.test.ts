import { describe, expect, it } from "vitest";

import { batchId, partBatchId } from "../batchId.js";

describe("batch IDs (ADR 0064)", () => {
  it("names a part as the page would, had it cut the run there", () => {
    const run = "7f0c-11";
    expect(partBatchId(batchId(run, 0, 1000), 0, 400)).toBe(batchId(run, 0, 400));
    expect(partBatchId(batchId(run, 0, 1000), 400, 600)).toBe(batchId(run, 400, 600));
    // What is left after the first part, taken again as a batch of its own.
    expect(partBatchId(batchId(run, 400, 600), 0, 600)).toBe(batchId(run, 400, 600));
  });

  it("tells the parts of a foreign ID apart", () => {
    expect(partBatchId("custom", 0, 5)).not.toBe(partBatchId("custom", 5, 5));
  });
});
