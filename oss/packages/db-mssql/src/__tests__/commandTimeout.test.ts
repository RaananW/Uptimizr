import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMssqlClient } from "../client.js";

const { requests } = vi.hoisted(() => ({ requests: [] as unknown[][] }));

vi.mock("mssql", () => {
  const request = (...args: unknown[]) => {
    requests.push(args);
    return { batch: async () => {}, query: async () => ({}) };
  };
  class ConnectionPool {
    static parseConnectionString = () => ({});
    on() {}
    connect = async () => this;
    request = request;
  }
  class Transaction {
    begin = async () => {};
    commit = async () => {};
    rollback = async () => {};
    request = request;
  }
  return { default: { ConnectionPool, Transaction } };
});

/** The driver cancels a request after 15 s, too short to index a large table (#407). */
describe("mssql command timeout", () => {
  const client = createMssqlClient({
    url: undefined,
    server: "localhost",
    port: 1433,
    database: "uptimizr",
    user: "sa",
    password: "unused",
    encrypt: false,
    trustServerCertificate: true,
    poolMax: 1,
  });

  beforeEach(() => void requests.splice(0));

  it("gives commands no time limit, in and outside a transaction", async () => {
    await client.command("SELECT 1");
    await client.transaction((tx) => tx.command("SELECT 1"));
    expect(requests).toEqual([[{ requestTimeout: 0 }], [{ requestTimeout: 0 }]]);
  });

  it("keeps the driver's limit for queries", async () => {
    await client.query("SELECT 1");
    await client.transaction((tx) => tx.query("SELECT 1"));
    expect(requests).toEqual([[], []]);
  });
});
