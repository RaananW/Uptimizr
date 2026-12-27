import { hashApiKey } from "@uptimizr/db";
import type { CollectorStore } from "./store.js";

/**
 * How long a key or project lookup is reused. It is also how long a revoked key
 * keeps working, so it stays at a few seconds and is documented with `revoke-key`.
 */
export const LOOKUP_CACHE_TTL_MS = 5_000;

/**
 * Remember what `lookup` answered for {@link LOOKUP_CACHE_TTL_MS}, counted from
 * when the lookup started. Concurrent calls for one key share a lookup. A miss
 * (`isHit` false) or an error is never kept, so a key or project created a moment
 * ago is accepted at once; that also bounds the map to keys that exist.
 *
 * Timed with a monotonic clock: if the system clock moved back, `Date.now()` would
 * keep a revoked key valid until it caught up.
 */
function cached<T>(
  lookup: (key: string) => Promise<T>,
  isHit: (value: T) => boolean,
  toCacheKey: (key: string) => string = (key) => key,
): (key: string) => Promise<T> {
  const entries = new Map<string, { value: Promise<T>; expiresAt: number }>();
  return (key) => {
    const cacheKey = toCacheKey(key);
    const now = performance.now();
    const known = entries.get(cacheKey);
    if (known && now < known.expiresAt) return known.value;

    const entry = { value: lookup(key), expiresAt: now + LOOKUP_CACHE_TTL_MS };
    entries.set(cacheKey, entry);
    const forget = (): void => {
      if (entries.get(cacheKey) === entry) entries.delete(cacheKey);
    };
    entry.value.then((value) => {
      if (!isHit(value)) forget();
    }, forget);
    return entry.value;
  };
}

/**
 * Put a short-lived cache in front of the two lookups that run on almost every
 * request: the API key, and the project of an ingest batch (#406, ADR 0062). It
 * sits above the store, so every engine saves the round trip. API keys are held
 * by hash, never in plain text. A route that sets `freshKey` skips the cache.
 */
export function withLookupCache(store: CollectorStore): CollectorStore {
  return {
    ...store,
    resolveApiKey: cached(
      (key) => store.resolveApiKey(key),
      (resolved) => resolved !== null,
      hashApiKey,
    ),
    projectExists: cached(
      (projectId) => store.projectExists(projectId),
      (exists) => exists,
    ),
  };
}
