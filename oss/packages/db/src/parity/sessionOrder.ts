/**
 * Cross-engine check that events which share a `ts` are read back in the order they were
 * sent (ADR 0065), whatever the engine does with ties.
 *
 * It doesn't fit {@link PARITY_CASES}, whose comparison ignores the order of rows and whose
 * events are inserted once for all cases. It writes to a project of its own, once per store.
 */

import { setTimeout } from "node:timers/promises";
import type { AnyEvent } from "@uptimizr/schema";
import { EventOrder, insertAsCollector } from "../events.js";
import { buildAggregateTrajectories, buildSessionTrajectory } from "../query/aggregations.js";
import type { Dialect, QuerySpec } from "../query/dialect.js";

/** What {@link diffSessionOrder} needs of a store. */
export interface SessionOrderStore {
  dialect: Dialect;
  insert(events: readonly AnyEvent[]): Promise<void>;
  stream(projectId: string, sessionId: string, pageRows?: number): AsyncIterable<AnyEvent>;
  query(spec: QuerySpec): Promise<readonly Record<string, unknown>[]>;
}

const PROJECT = "parity-order";
const T0 = Date.UTC(2024, 5, 17, 10, 0, 0, 123);
/** Pages that end inside a millisecond, and one that holds a whole session. */
const PAGE_ROWS = [1, 2, 7, 64, 5_000];
/** Several of each session, because an engine without a tie-breaker is right now and then. */
const COPIES = 8;

/** An event `ms` after T0. `n` marks its place in the session, in a field every type has. */
type Sent = (sessionId: string, n: number) => AnyEvent;

function at(ms: number, type: string, extra: Record<string, unknown> = {}): Sent {
  return (sessionId, n) =>
    ({
      type,
      projectId: PROJECT,
      sessionId,
      ts: T0 + ms,
      sdkVersion: "1.0.0",
      sceneId: `n${n}`,
      ...extra,
    }) as AnyEvent;
}

const start = (ms: number) => at(ms, "session_start");
const end = (ms: number) => at(ms, "session_end", { durationMs: 1, reason: "manual" });
const click = (ms: number) => at(ms, "pointer_click", { screen: [0.5, 0.5] });
/** Rows of different sizes don't land next to each other in a row store. */
const custom = (ms: number, size = 0) =>
  at(ms, "custom", { name: "c", props: { text: "x".repeat(size) } });
const camera = (ms: number, x: number) =>
  at(ms, "camera_sample", { position: [x, 0, 0], direction: [0, 0, 1] });
const node = (ms: number) =>
  at(ms, "node_transform", { nodeId: "door", position: [0, 0, 0], rotation: [0, 0, 0, 1] });

const sizeOf = (i: number) => (i * 379) % 900;

/** Each session as the batches the client sends, one after the other. */
const SESSIONS: Record<string, Sent[][]> = {
  // Types whose names sort in the opposite order: ClickHouse sorts its table by type.
  types: [[start(0), click(0), camera(0, 0), camera(5, 1)]],
  end: [[start(0), custom(9, 700), click(9), custom(9), custom(9, 300), end(9)]],
  "batches in one ms": [
    [start(0), click(0), custom(0, 500)],
    [custom(0), camera(0, 0), click(0)],
    [custom(0, 800), camera(0, 1), end(0)],
  ],
  // More rows than one INSERT statement holds on SQL Server and Postgres.
  "a long ms": [
    Array.from({ length: 620 }, (_, i) =>
      i % 3 === 0 ? camera(0, i) : i % 3 === 1 ? click(0) : custom(0, sizeOf(i)),
    ),
  ],
  // Wide events come before node samples of the same ms (ADR 0027), each in their order.
  nodes: [
    [start(0), node(0), custom(0, 600), node(0), click(0), node(3), node(3), camera(3, 0)],
    [node(3), custom(3, 200), click(3), node(3)],
  ],
};

const label = (event: AnyEvent) => String((event as { sceneId?: string }).sceneId);

async function collect(events: AsyncIterable<AnyEvent>): Promise<AnyEvent[]> {
  const collected: AnyEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

/** Number a session's events in the order they are sent. */
function numbered(sessionId: string, batches: readonly Sent[][]): AnyEvent[][] {
  let n = 0;
  return batches.map((batch) => batch.map((sent) => sent(sessionId, n++)));
}

/** The order a read must have: by `ts`, then wide events before nodes, then as sent. */
function expected(events: readonly AnyEvent[]): string[] {
  const isNode = (event: AnyEvent) => (event.type === "node_transform" ? 1 : 0);
  return [...events].sort((a, b) => a.ts - b.ts || isNode(a) - isNode(b)).map(label);
}

/** The first place where two orders differ, or `undefined`. */
function difference(got: readonly string[], want: readonly string[]): string | undefined {
  const i = want.findIndex((value, index) => got[index] !== value);
  if (i < 0 && got.length === want.length) return undefined;
  const from = Math.max(0, i);
  const show = (labels: readonly string[]) => labels.slice(from, from + 4).join(" ");
  return `${got.length} of ${want.length} events, from ${from}: got ${show(got)}, sent ${show(want)}`;
}

/** Store sessions full of ties and describe everything that comes back in another order. */
export async function diffSessionOrder(store: SessionOrderStore): Promise<string[]> {
  const errors: string[] = [];
  const check = (what: string, got: readonly string[], want: readonly string[]) => {
    const found = difference(got, want);
    if (found) errors.push(`${what}: ${found}`);
  };

  const sessions = Object.entries(SESSIONS).flatMap(([name, batches]) =>
    Array.from({ length: COPIES }, (_, copy) => {
      const id = `${name} ${copy}`;
      return { id, batches: numbered(id, batches) };
    }),
  );
  // All sessions are written at the same time. The batches of one wait for each other, as
  // they do in the SDK.
  await Promise.all(
    sessions.map(async ({ batches }) => {
      for (const batch of batches) await store.insert(batch);
    }),
  );

  for (const { id, batches } of sessions) {
    const sent = batches.flat();
    for (const pageRows of PAGE_ROWS) {
      const read = await collect(store.stream(PROJECT, id, pageRows));
      check(`session "${id}" in pages of ${pageRows}`, read.map(label), expected(sent));
    }
  }

  // The camera's `x` is its place among the samples of its session.
  const walk = SESSIONS["a long ms"]!.flat().length;
  const xs = Array.from({ length: Math.ceil(walk / 3) }, (_, i) => String(i * 3));
  const range = { since: T0 - 1, until: T0 + 1_000 };
  const trajectory = await store.query(
    buildSessionTrajectory(PROJECT, { ...range, session: "a long ms 0" }, store.dialect),
  );
  check(
    "session trajectory",
    trajectory.map((row) => String(row.x)),
    xs,
  );
  const paths = await store.query(
    buildAggregateTrajectories(PROJECT, { ...range, cellSize: 1, limit: 10_000 }, store.dialect),
  );
  check(
    "aggregate paths",
    paths.filter((row) => row.session_id === "a long ms 0").map((row) => String(row.gx)),
    xs,
  );

  // A batch that is stored twice, because its answer was lost, comes back as two copies.
  const [again] = numbered("sent twice", [[start(0), click(0), custom(0, 400), camera(0, 0)]]);
  await store.insert(again!);
  await store.insert(again!);
  const twice = await collect(store.stream(PROJECT, "sent twice", 3));
  check("batch sent twice", twice.map(label), [...again!, ...again!].map(label));

  // The batches of one session go through two collectors in turn, and the clock of the first
  // is two hours ahead. Only the time the database gives a batch tells which came first.
  const ahead = new EventOrder(() => Date.now() + 3_600_000);
  const behind = new EventOrder(() => Date.now() - 3_600_000);
  const relayed = numbered(
    "two collectors",
    Array.from({ length: 6 }, () => [click(0), custom(0, 400), camera(0, 0), node(0)]),
  );
  for (const [i, batch] of relayed.entries()) {
    await insertAsCollector(i % 2 ? behind : ahead, () => store.insert(batch));
    await setTimeout(5); // two of the stores keep that time in milliseconds
  }
  for (const pageRows of [3, 5_000]) {
    const read = await collect(store.stream(PROJECT, "two collectors", pageRows));
    check("two collectors whose clocks differ", read.map(label), expected(relayed.flat()));
  }

  // Two batches of a session that arrive together, as when a page closes: which one is first
  // is up to the network, but each stays in order.
  const together = numbered("together", [
    Array.from({ length: 90 }, (_, i) => (i % 2 ? click(0) : custom(0, sizeOf(i)))),
    Array.from({ length: 90 }, (_, i) => (i % 2 ? camera(0, i) : custom(0, sizeOf(i)))),
  ]);
  await Promise.all(together.map((batch) => store.insert(batch)));
  const mixed = (await collect(store.stream(PROJECT, "together", 50))).map(label);
  for (const batch of together) {
    const labels = new Set(batch.map(label));
    check(
      "batches that arrive together",
      mixed.filter((value) => labels.has(value)),
      batch.map(label),
    );
  }

  return errors;
}
