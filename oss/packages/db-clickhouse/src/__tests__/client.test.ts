import { describe, expect, it } from "vitest";
import { createClickhouseClient } from "../client.js";

const open = (url: string) =>
  createClickhouseClient({ url, username: "default", password: "", database: "uptimizr" });

describe("the ClickHouse URL", () => {
  it.each([
    "http://u:SECRETPW/x@host:8123",
    "http://u:1234?SECRETPW@host",
    "http://u:SECRETPW%@host:99999",
    "http://host;password=SECRETPW",
    "http://u:x@host&password=SECRETPW:8123",
    "u:SECRETPW@host:8123",
  ])("is refused without being repeated: %s", (url) => {
    expect(() => open(url)).toThrow(/^The ClickHouse settings are not valid\.((?!SECRETPW).)*$/);
  });

  it.each(["http://localhost:8123", "https://u:p%40%2F@ch.example:8443", "http://[::1]:8123"])(
    "is accepted: %s",
    async (url) => {
      await open(url).close();
    },
  );
});
