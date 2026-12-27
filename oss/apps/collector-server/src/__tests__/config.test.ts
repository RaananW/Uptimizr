import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";

const baseEnv = { VISITOR_HASH_SECRET: "test-secret" };

describe("loadConfig — COLLECTOR_TRUST_PROXY", () => {
  it("defaults to not trusting proxy headers", () => {
    expect(loadConfig({ ...baseEnv }).trustProxy).toBe(false);
    expect(loadConfig({ ...baseEnv, COLLECTOR_TRUST_PROXY: "" }).trustProxy).toBe(false);
  });

  it("parses booleans case-insensitively", () => {
    expect(loadConfig({ ...baseEnv, COLLECTOR_TRUST_PROXY: "true" }).trustProxy).toBe(true);
    expect(loadConfig({ ...baseEnv, COLLECTOR_TRUST_PROXY: "TRUE" }).trustProxy).toBe(true);
    expect(loadConfig({ ...baseEnv, COLLECTOR_TRUST_PROXY: "false" }).trustProxy).toBe(false);
  });

  it("passes an IP, CIDR, or comma-separated list through to Fastify", () => {
    expect(loadConfig({ ...baseEnv, COLLECTOR_TRUST_PROXY: "10.0.0.1" }).trustProxy).toBe(
      "10.0.0.1",
    );
    expect(loadConfig({ ...baseEnv, COLLECTOR_TRUST_PROXY: " 10.0.0.0/8 " }).trustProxy).toBe(
      "10.0.0.0/8",
    );
    expect(
      loadConfig({ ...baseEnv, COLLECTOR_TRUST_PROXY: "10.0.0.1,192.168.0.0/16" }).trustProxy,
    ).toBe("10.0.0.1,192.168.0.0/16");
  });

  // Fastify 5.12.1 fails closed on a numeric trustProxy (it cannot validate the
  // immediate peer), which would silently bucket the visitor hash and rate limit
  // on the proxy's IP. Fail at startup instead of degrading in production.
  it("rejects a bare hop count rather than silently ignoring proxy headers", () => {
    expect(() => loadConfig({ ...baseEnv, COLLECTOR_TRUST_PROXY: "1" })).toThrow(
      /no longer accepts a hop count/,
    );
    expect(() => loadConfig({ ...baseEnv, COLLECTOR_TRUST_PROXY: "0" })).toThrow(
      /no longer accepts a hop count/,
    );
  });
});

describe("loadConfig — hosted MCP transport (#313)", () => {
  it("keeps the hosted transport off unless it is explicitly enabled", () => {
    expect(loadConfig({ ...baseEnv }).mcpHttpEnabled).toBe(false);
    expect(loadConfig({ ...baseEnv, COLLECTOR_MCP_HTTP: "0" }).mcpHttpEnabled).toBe(false);
    expect(loadConfig({ ...baseEnv, COLLECTOR_MCP_HTTP: "1" }).mcpHttpEnabled).toBe(true);
    expect(loadConfig({ ...baseEnv, COLLECTOR_MCP_HTTP: "true" }).mcpHttpEnabled).toBe(true);
  });

  it("defaults the session cap and idle TTL", () => {
    const config = loadConfig({ ...baseEnv });
    expect(config.mcpMaxSessions).toBe(50);
    expect(config.mcpSessionTtlMs).toBe(1_800_000);
  });

  it("reads an operator's caps and ignores unusable values", () => {
    expect(loadConfig({ ...baseEnv, COLLECTOR_MCP_MAX_SESSIONS: "8" }).mcpMaxSessions).toBe(8);
    expect(loadConfig({ ...baseEnv, COLLECTOR_MCP_SESSION_TTL_MS: "60000" }).mcpSessionTtlMs).toBe(
      60_000,
    );
    // A zero or a typo must not turn into "no sessions allowed".
    expect(loadConfig({ ...baseEnv, COLLECTOR_MCP_MAX_SESSIONS: "0" }).mcpMaxSessions).toBe(50);
    expect(loadConfig({ ...baseEnv, COLLECTOR_MCP_MAX_SESSIONS: "lots" }).mcpMaxSessions).toBe(50);
  });
});

describe("loadConfig — EVENT_RETENTION_DAYS", () => {
  it("keeps events forever unless it is set", () => {
    expect(loadConfig({ ...baseEnv }).eventRetentionDays).toBe(0);
    expect(loadConfig({ ...baseEnv, EVENT_RETENTION_DAYS: "" }).eventRetentionDays).toBe(0);
    expect(loadConfig({ ...baseEnv, EVENT_RETENTION_DAYS: "0" }).eventRetentionDays).toBe(0);
  });

  it("reads a number of days", () => {
    expect(loadConfig({ ...baseEnv, EVENT_RETENTION_DAYS: " 90 " }).eventRetentionDays).toBe(90);
  });

  it("refuses a value that would silently keep events forever", () => {
    for (const value of ["30d", "forever", "-1", "Infinity"]) {
      expect(() => loadConfig({ ...baseEnv, EVENT_RETENTION_DAYS: value })).toThrow(
        /EVENT_RETENTION_DAYS must be a number of days/,
      );
    }
  });
});

describe("loadConfig — AUDIT_RETENTION_DAYS", () => {
  it("keeps audit rows for 30 days when it is unset", () => {
    expect(loadConfig({ ...baseEnv }).auditRetentionDays).toBe(30);
  });

  // What a Compose file passes for `${AUDIT_RETENTION_DAYS:-}`.
  it("keeps audit rows forever when it is empty", () => {
    expect(loadConfig({ ...baseEnv, AUDIT_RETENTION_DAYS: "" }).auditRetentionDays).toBe(0);
  });

  it("keeps audit rows forever when it is only whitespace", () => {
    expect(loadConfig({ ...baseEnv, AUDIT_RETENTION_DAYS: " \t " }).auditRetentionDays).toBe(0);
  });

  it("reads a number of days, and 0 as forever", () => {
    expect(loadConfig({ ...baseEnv, AUDIT_RETENTION_DAYS: " 90 " }).auditRetentionDays).toBe(90);
    expect(loadConfig({ ...baseEnv, AUDIT_RETENTION_DAYS: "0" }).auditRetentionDays).toBe(0);
  });

  it("refuses a value that would silently keep audit rows forever", () => {
    for (const value of ["30d", "forever", "-1", "Infinity"]) {
      expect(() => loadConfig({ ...baseEnv, AUDIT_RETENTION_DAYS: value })).toThrow(
        /AUDIT_RETENTION_DAYS must be a number of days/,
      );
    }
  });
});
