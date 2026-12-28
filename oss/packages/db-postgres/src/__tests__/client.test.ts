import { describe, expect, it } from "vitest";
import { createPostgresClient } from "../client.js";

const open = (url: string) => createPostgresClient({ url, schema: "public", poolMax: 1 });

describe("the Postgres address", () => {
  it.each([
    "//u:SECRETPW@host:5432/db",
    "u:SECRETPW@host/db",
    "SECRETPW",
    "host=h password=SECRETPW",
    "localhost:5432:db:u:SECRETPW",
    "postgres://127.0.0.1;user=u;password=SECRETPW",
    "postgres://u:x@host&password=SECRETPW/db",
    "postgres://u:x@host/db&password=SECRETPW",
    "postgres://u;password=SECRETPW:x@host/db",
    "postgres:/u:SECRETPW@host/db",
    "postgres:u:SECRETPW@host/db",
    "postgres://host:5432/SECRETPW@x/db",
    "postgres://u:SECRETPW/x@host/db",
    "postgres://u:SECRETPW?x@host/db",
    "postgres://u:SECRETPW#x@host/db",
  ])("is refused without being repeated: %s", (url) => {
    expect(() => open(url)).toThrow(/^Invalid Postgres address\. POSTGRES_URL((?!SECRETPW).)*$/);
  });

  it.each([
    "postgres://u:p@host/db",
    "postgresql://u:p%40%2F@host:5432/db?sslmode=require",
    "postgres://u:p@[::1]:5432/db",
    "postgres://u:p@a.example,b.example:5432/db",
    "postgres:///db?host=/var/run/postgresql",
    "postgres://%2Fvar%2Frun%2Fpostgresql/db",
    "socket:/var/run/postgresql?db=stats",
    "/var/run/postgresql stats",
    "/var/run/postgresql",
    "",
  ])("is accepted: %s", async (url) => {
    await open(url).close();
  });

  it("still reports what else is wrong with it", () => {
    expect(() => open("postgres://u:p@host/db?sslrootcert=/no/such/file.pem")).toThrow(/ENOENT/);
  });
});
