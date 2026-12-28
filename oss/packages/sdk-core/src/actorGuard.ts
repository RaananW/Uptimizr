/**
 * Resolving scene actors with the app's own function, which may throw.
 *
 * A resolver runs while the collector starts and on every sample after that. An exception
 * from it would keep the whole collector from starting, or end the frame loop that all
 * `"frame"` channels share, so it only costs that actor that sample.
 */

/**
 * See {@link createActorGuard}.
 * @internal
 */
export interface ActorGuard {
  /** Resolve the actor `id`, or return `null`, as for an actor not in the scene yet. */
  resolve<Node>(id: string, resolver: () => Node | null): Node | null;
}

/**
 * Create a guard for one collector start. It logs the first failure of each actor.
 * @internal Shared by the built-in connectors.
 */
export function createActorGuard(): ActorGuard {
  const logged = new Set<string>();
  return {
    resolve(id, resolver) {
      try {
        return resolver();
      } catch (error) {
        if (!logged.has(id)) {
          logged.add(id);
          console.warn(
            // Constant, because the console reads its first argument as a format string.
            '[uptimizr] resolving actor "%s" failed; it is not captured while that lasts',
            id,
            error,
          );
        }
        return null;
      }
    },
  };
}
