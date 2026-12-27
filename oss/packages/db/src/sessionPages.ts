import type { AnyEvent } from "@uptimizr/schema";

/** Stored rows per page of a session read. ADR 0063 has the measurements behind it. */
export const SESSION_PAGE_ROWS = 5_000;

/** A slice of a session by event time, in epoch ms: after `after`, up to and including `until`. */
export interface SessionRange {
  after?: number;
  until?: number;
}

/** What a store provides for {@link readSessionPages}. Each call is one short query. */
export interface SessionPageSource {
  /** The `ts` of every `pageRows`-th row of the session, across both event tables, ascending. */
  pageEnds(pageRows: number): Promise<number[]>;
  /** The range's rows of the wide `events` table, in `ts` order. */
  events(range: SessionRange): Promise<AnyEvent[]>;
  /** The range's `node_transform` samples, in `ts` order. */
  nodeSamples(range: SessionRange): Promise<AnyEvent[]>;
}

/** A range as SQL conditions on `ts`. `bound` renders an epoch-ms value in the store's dialect. */
export function rangeConditions(
  { after, until }: SessionRange,
  bound: (epochMs: number) => string,
): string {
  const from = after === undefined ? "" : ` AND ts > ${bound(after)}`;
  const to = until === undefined ? "" : ` AND ts <= ${bound(until)}`;
  return from + to;
}

/**
 * Read a session in `ts` order, one page at a time (ADR 0063), so memory stays
 * bounded and the event loop is free between pages. No query stays open while the
 * caller consumes a page.
 *
 * Pages are ranges of `ts`, so events that share a `ts` are always in the same page.
 */
export async function* readSessionPages(
  source: SessionPageSource,
  pageRows: number,
): AsyncGenerator<AnyEvent> {
  // The last page has no end: it also takes what follows the last full page.
  const ends = [...new Set(await source.pageEnds(pageRows)), undefined];
  let after: number | undefined;
  for (const until of ends) {
    const range = { after, until };
    const events = await source.events(range);
    yield* mergeByTs(events, await source.nodeSamples(range));
    after = until;
  }
}

/** Collect a session read into an array. */
export async function collectEvents(stream: AsyncIterable<AnyEvent>): Promise<AnyEvent[]> {
  const events: AnyEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

/**
 * Merge two `ts`-ordered lists into one. On equal `ts`, wide events come before
 * node samples, so replay sees a single ordered timeline (ADR 0027 §8).
 */
function* mergeByTs(wide: readonly AnyEvent[], nodes: readonly AnyEvent[]): Generator<AnyEvent> {
  let j = 0;
  for (const event of wide) {
    while (j < nodes.length && nodes[j]!.ts < event.ts) yield nodes[j++]!;
    yield event;
  }
  while (j < nodes.length) yield nodes[j++]!;
}
