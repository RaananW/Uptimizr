/**
 * The batch ID sent as `meta.batchId` in a collect request (ADR 0064), so that a
 * collector can recognise a batch it already has.
 *
 * The rule: **the same ID always means the same events**. An ID names a run of events
 * (a random token, made when the events first go into a batch) and the part of it that
 * the request carries: `<run>:<position of the first event>+<number of events>`. A
 * batch that is sent again unchanged gets the same ID by construction, and one that is
 * cut differently gets another, whichever thread cuts it.
 *
 * It is not a visitor or device ID (ADR 0003): a run holds the events of one batch, its
 * token is kept in memory only, and no two runs share one.
 *
 * This module must stay dependency-free: the offload worker imports it, and anything
 * imported here ships in the worker bundle too.
 */
export function batchId(run: string, first: number, count: number): string {
  return `${run}:${first}+${count}`;
}

/** The ID of `count` events of a batch, starting at its event number `offset`. */
export function partBatchId(id: string, offset: number, count: number): string {
  const [, run, first] = /^(.*):(\d+)\+\d+$/.exec(id) ?? [];
  // Not one of ours: a position inside the batch still tells its parts apart.
  return run === undefined
    ? batchId(id, offset, count)
    : batchId(run, Number(first) + offset, count);
}
