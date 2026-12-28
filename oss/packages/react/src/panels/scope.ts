import type { PanelContext } from "./contract";

/**
 * What a panel's data is about: everything in the context that a viewer chooses.
 * The time bounds in `params` are left out, because a live refresh moves them on its
 * own (a relative window's `until` advances to now); `filters` has the window that
 * was picked.
 */
export function panelScope(ctx: PanelContext): string {
  return JSON.stringify({
    connection: [ctx.baseUrl, ctx.apiKey],
    surface: ctx.surface,
    sessionId: ctx.sessionId ?? null,
    settings: ctx.settings,
    filters: ctx.filters,
    params: { ...ctx.params, since: undefined, until: undefined },
  });
}

/**
 * The same without the bounds in `filters`. A host may keep a live range there and
 * move it on every refresh, and such a refresh is still about the same thing.
 */
export function panelScopeWithoutBounds(ctx: PanelContext): string {
  return panelScope({ ...ctx, filters: { ...ctx.filters, since: undefined, until: undefined } });
}
