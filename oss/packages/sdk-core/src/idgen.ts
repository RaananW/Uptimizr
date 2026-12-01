/**
 * Generate a random, non-persistent identifier.
 *
 * Used for in-memory session IDs only. Per ADR 0003 the SDK never stores a durable
 * identifier on the client, so these IDs live only for the lifetime of the page.
 *
 * Prefers the Web Crypto API. `crypto.randomUUID` exists only in secure contexts
 * (https or localhost), so a page served over plain http falls back to a v4 UUID
 * built from `crypto.getRandomValues`, which browsers expose in every context.
 * `Math.random` is used only where there is no Web Crypto at all (for example a
 * React Native runtime without a polyfill).
 */
export function randomId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") {
    return c.randomUUID();
  }
  if (c && typeof c.getRandomValues === "function") {
    return uuidFromBytes(c.getRandomValues(new Uint8Array(16)));
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Format 16 random bytes as an RFC 9562 version-4 UUID. */
function uuidFromBytes(bytes: Uint8Array): string {
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40; // version 4
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // variant 10xx
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
