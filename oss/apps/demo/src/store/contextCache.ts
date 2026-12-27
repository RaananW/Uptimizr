import type { buildProjectContext, ContextStore } from "./projectContext.js";

/**
 * How long a built document is reused, as on the collector. The assistant depends on
 * it: a repeated read has to return the same document for its fetch to settle.
 */
const CACHE_TTL_MS = 30_000;

type ProjectContext = Awaited<ReturnType<typeof buildProjectContext>>;

let cache = new WeakMap<ContextStore, { expiresAt: number; document: ProjectContext }>();

/**
 * The project context document, reusing a recent one of the same store. The builder
 * brings the whole metric registry, so it loads on the first read and not with the
 * welcome screen.
 */
export async function readProjectContext(
  db: ContextStore,
  servesRoute: (path: string) => boolean,
  now: number = Date.now(),
): Promise<ProjectContext> {
  const cached = cache.get(db);
  if (cached && cached.expiresAt > now) return cached.document;
  // Held across the build: if the data is cleared meanwhile, the document lands in a
  // cache nobody reads any more.
  const target = cache;
  const { buildProjectContext } = await import("./projectContext.js");
  const document = await buildProjectContext(db, servesRoute, now);
  target.set(db, { expiresAt: now + CACHE_TTL_MS, document });
  return document;
}

/** Forget every document, built or being built, for when the data has been cleared. */
export function forgetProjectContext(): void {
  cache = new WeakMap();
}
