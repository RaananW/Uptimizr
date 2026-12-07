/**
 * A shared budget for held-open SSE connections (ADR 0032 §6).
 *
 * The live endpoints and the conditional-subscription stream (#311) are the
 * same kind of resource: a socket the collector keeps open, a subscriber on an
 * in-process bus, and a heartbeat timer. `LIVE_MAX_CONNECTIONS` is meant to
 * bound *that*, so they draw on one counter rather than one each — otherwise the
 * setting silently means "up to 2 × max", and grows every time another SSE
 * surface is added.
 */
export interface ConnectionLimiter {
  /** Take a slot, or `false` when the budget is exhausted. */
  acquire(): boolean;
  /** Return a slot. Never drops below zero, so a double release is harmless. */
  release(): void;
  /** Slots currently held (for tests). */
  readonly open: number;
  /** The configured ceiling. */
  readonly max: number;
}

/** Create a limiter over `max` concurrent connections. */
export function createConnectionLimiter(max: number): ConnectionLimiter {
  const ceiling = Math.max(0, Math.trunc(max));
  let open = 0;
  return {
    acquire() {
      if (open >= ceiling) return false;
      open += 1;
      return true;
    },
    release() {
      if (open > 0) open -= 1;
    },
    get open() {
      return open;
    },
    get max() {
      return ceiling;
    },
  };
}

/** Streams one session may have open through session tokens. */
export const MAX_STREAMS_PER_SESSION = 20;

/**
 * What session tokens may take of the live budget (ADR 0058 §5). They are handed
 * to visitors, so one visitor, or all of them, must not lock the project's own
 * dashboard out: a quarter of the budget stays out of their reach.
 */
export interface SessionBudget {
  /** Whether `key` may open another stream. */
  hasRoom(key: string): boolean;
  add(key: string): void;
  remove(key: string): void;
}

/** Create the session tokens' share of a budget of `max` connections. */
export function createSessionBudget(max: number): SessionBudget {
  const ceiling = Math.ceil(max * 0.75);
  const open = new Map<string, number>();
  let total = 0;
  return {
    hasRoom: (key) => total < ceiling && (open.get(key) ?? 0) < MAX_STREAMS_PER_SESSION,
    add(key) {
      total += 1;
      open.set(key, (open.get(key) ?? 0) + 1);
    },
    remove(key) {
      const left = (open.get(key) ?? 0) - 1;
      if (left < 0) return;
      total -= 1;
      if (left === 0) open.delete(key);
      else open.set(key, left);
    },
  };
}
