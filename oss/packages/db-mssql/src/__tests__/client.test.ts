import { readDbSettings } from "@uptimizr/db";
import { describe, expect, it } from "vitest";
import { createMssqlClient } from "../client.js";

const open = (url: string) => createMssqlClient(readDbSettings({ MSSQL_URL: url }).mssql);

describe("the SQL Server connection string", () => {
  it.each([
    "Server=host;Database=d;User Id=sa,Password=SECRETPW",
    "Server=host;Database=d;User Id=sa Password=SECRETPW",
    "Server=host;Database=d;User Id=sa|pwd: SECRETPW",
    "Server=u:SECRETPW@host;Database=d",
    "Server=host Password=SECRETPW;Database=d",
    "Server=host|SECRETPW;Database=d",
    "Server=host/SECRETPW;Database=d",
    "Server=host&SECRETPW;Database=d",
    "Server=host:1433;Database=d",
  ])("is refused without being repeated: %s", (url) => {
    expect(() => open(url)).toThrow(
      /^Invalid SQL Server host name or login\.((?!SECRETPW).)*Server=host,1433((?!SECRETPW).)*$/,
    );
  });

  it.each([
    "Server=host,1433;Database=d;User Id=sa;Password=a,b@c:d=e",
    "Server=tcp:host.database.windows.net,1433;Database=d;User Id=sa@host;Password=p",
    "Server=host\\INSTANCE;Database=d;User Id=DOMAIN\\pwd-reader;Password=p",
    "Server=(local);Database=d",
    "Server=::1;Database=d",
    "Server=[::1],1433;Database=d",
  ])("is accepted: %s", async (url) => {
    await open(url).close();
  });
});
