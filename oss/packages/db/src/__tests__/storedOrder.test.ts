import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildAggregateTrajectories,
  buildSessionTrajectory,
  clickhouseDialect,
  duckdbDialect,
  mssqlDialect,
  postgresDialect,
  reserveEventOrder,
} from "../index.js";

/** The order of events that share a `ts` (ADR 0065). The stores' suites check it on real data. */
describe("storedOrder", () => {
  const RANK = "CASE event_type WHEN 'session_start' THEN 0 WHEN 'session_end' THEN 2 ELSE 1 END";

  it("orders by batch, then by position in the batch, then old rows", () => {
    expect(postgresDialect.storedOrder("mixed")).toBe(`inserted_at, event_order, ${RANK}, ctid`);
    expect(mssqlDialect.storedOrder("mixed")).toBe(
      `inserted_at, event_order, ${RANK}, %%physloc%%`,
    );
    expect(clickhouseDialect.storedOrder("mixed")).toBe(`inserted_at, event_order, ${RANK}`);
    expect(duckdbDialect.storedOrder("mixed")).toBe("rowid");
  });

  it("sorts rows of one type, and node samples, without the type", () => {
    for (const d of [postgresDialect, mssqlDialect, clickhouseDialect, duckdbDialect]) {
      expect(d.storedOrder("single"), d.name).not.toContain("event_type");
    }
  });

  it("is the tie-breaker of the trajectory and of the aggregate paths", () => {
    for (const d of [postgresDialect, mssqlDialect, clickhouseDialect, duckdbDialect]) {
      const ties = `ts ASC, ${d.storedOrder("single")}`;
      expect(buildSessionTrajectory("p", { session: "s" }, d).query, d.name).toContain(ties);
      expect(buildAggregateTrajectories("p", {}, d).query, d.name).toContain(ties);
    }
  });
});

describe("reserveEventOrder", () => {
  afterEach(() => vi.useRealTimers());

  it("gives every event a number of its own, also when the clock stands still or steps back", () => {
    vi.useFakeTimers({ now: Date.UTC(2100, 0, 1) });
    const first = reserveEventOrder(5000);
    expect(first).toBe(Date.UTC(2100, 0, 1) * 1000);
    expect(reserveEventOrder(1)).toBe(first + 5000);
    vi.setSystemTime(Date.UTC(2099, 0, 1));
    expect(reserveEventOrder(3)).toBe(first + 5001);
    expect(reserveEventOrder(0)).toBe(first + 5004);
    expect(reserveEventOrder(2)).toBe(first + 5004);
    vi.setSystemTime(Date.UTC(2100, 0, 2));
    expect(reserveEventOrder(1)).toBe(Date.UTC(2100, 0, 2) * 1000);
    expect(Number.isSafeInteger(reserveEventOrder(1))).toBe(true);
  });
});
