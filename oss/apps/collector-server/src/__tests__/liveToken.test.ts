import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { mintLiveToken, mintSessionToken, readLiveToken } from "../liveToken.js";

const SECRET = "live-secret";

/** The claims of a valid project token, else `null`. */
function verifyLiveToken(token: string, secret: string, now: number) {
  const result = readLiveToken(token, secret, now);
  if (result.kind !== "project") return null;
  return { projectId: result.projectId, capabilities: result.capabilities };
}

describe("live token", () => {
  it("round-trips a project id and its capabilities within its lifetime", () => {
    const { token, expiresAt } = mintLiveToken("p1", ["query", "query:raw"], SECRET, 1_000, 0);
    expect(expiresAt).toBe(1_000);
    expect(verifyLiveToken(token, SECRET, 500)).toEqual({
      projectId: "p1",
      capabilities: ["query", "query:raw"],
    });
  });

  it("rejects an expired token", () => {
    const { token } = mintLiveToken("p1", ["query"], SECRET, 1_000, 0);
    expect(verifyLiveToken(token, SECRET, 1_000)).toBeNull();
    expect(verifyLiveToken(token, SECRET, 5_000)).toBeNull();
  });

  it("rejects a token signed with a different secret", () => {
    const { token } = mintLiveToken("p1", ["query"], SECRET, 1_000, 0);
    expect(verifyLiveToken(token, "other-secret", 0)).toBeNull();
  });

  it("rejects a tampered payload", () => {
    const { token } = mintLiveToken("p1", ["query"], SECRET, 1_000, 0);
    const [, sig] = token.split(".");
    const forged = `${Buffer.from(JSON.stringify({ p: "p2", e: 1_000 })).toString("base64url")}.${sig}`;
    expect(verifyLiveToken(forged, SECRET, 0)).toBeNull();
  });

  it("rejects a forged capability escalation (#309)", () => {
    // The capability set is inside the signed payload, so a client cannot widen
    // its own token from `query` to `query:raw`.
    const { token } = mintLiveToken("p1", ["query"], SECRET, 1_000, 0);
    const [, sig] = token.split(".");
    const forged = `${Buffer.from(
      JSON.stringify({ p: "p1", e: 1_000, c: ["query", "query:raw"] }),
    ).toString("base64url")}.${sig}`;
    expect(verifyLiveToken(forged, SECRET, 0)).toBeNull();
  });

  it("treats a pre-#309 token (no capability claim) as a plain reader", () => {
    // Minted by an older collector: `{p, e}` only. It must keep working across
    // an upgrade, but must not imply `query:raw`.
    const payload = Buffer.from(JSON.stringify({ p: "p1", e: 1_000 })).toString("base64url");
    const sig = createHmac("sha256", SECRET).update(payload).digest("base64url");
    expect(verifyLiveToken(`${payload}.${sig}`, SECRET, 0)).toEqual({
      projectId: "p1",
      capabilities: ["query"],
    });
  });

  it("rejects malformed tokens", () => {
    expect(verifyLiveToken("", SECRET, 0)).toBeNull();
    expect(verifyLiveToken("no-dot", SECRET, 0)).toBeNull();
    expect(verifyLiveToken(".sig", SECRET, 0)).toBeNull();
    expect(verifyLiveToken("payload.", SECRET, 0)).toBeNull();
  });
});

describe("session token", () => {
  const mint = (): string => mintSessionToken("p1", "s1", SECRET, 1_000, 0).token;

  it("round-trips its project and session, and reports expiry", () => {
    expect(readLiveToken(mint(), SECRET, 500)).toEqual({
      kind: "session",
      projectId: "p1",
      sessionId: "s1",
      expiresAt: 1_000,
    });
    expect(readLiveToken(mint(), SECRET, 1_000)).toEqual({
      kind: "refused",
      code: "token_expired",
    });
  });

  it("is refused by a collector that predates it", () => {
    // What every release up to 2.4.x does: split at the first dot and check the
    // signature over what comes before it.
    const token = mint();
    const dot = token.indexOf(".");
    const expected = createHmac("sha256", SECRET).update(token.slice(0, dot)).digest("base64url");
    expect(token.slice(dot + 1)).not.toBe(expected);
  });

  it("cannot be turned into a project token, or the other way round", () => {
    const [, payload, signature] = mint().split(".");
    expect(readLiveToken(`${payload}.${signature}`, SECRET, 0).kind).toBe("refused");
    const project = mintLiveToken("p1", ["query", "query:raw"], SECRET, 1_000, 0).token;
    expect(readLiveToken(`s1.${project}`, SECRET, 0).kind).toBe("refused");
  });

  it("rejects a changed session id", () => {
    const signature = mint().split(".")[2];
    const payload = Buffer.from(JSON.stringify({ p: "p1", s: "s2", e: 1_000 })).toString(
      "base64url",
    );
    expect(readLiveToken(`s1.${payload}.${signature}`, SECRET, 0)).toEqual({
      kind: "refused",
      code: "token_invalid",
    });
  });

  it("rejects malformed tokens", () => {
    for (const token of ["s1.", "s1..", "s1.x", "s1.x.", "s1..x", ""]) {
      expect(readLiveToken(token, SECRET, 0), token).toEqual({
        kind: "refused",
        code: "token_invalid",
      });
    }
  });
});
