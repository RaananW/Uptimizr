"use client";

import { useEffect, useRef, useState } from "react";
import type { AsyncState } from "../useAsync";
import type { PanelContext, PanelDefinition } from "./contract";

/** What {@link usePanelData} returns. */
export interface PanelDataState<TData> extends AsyncState<TData> {
  /**
   * Whether `data` was loaded for other filters, another session, other settings
   * or another collector than the context has now. It stays on screen until its
   * replacement arrives, so mark it. `false` for data that is only a live refresh
   * behind.
   */
  outdated: boolean;
}

/**
 * What a load is about: everything in the context that a viewer chooses. The time
 * bounds in `params` are left out, because a live refresh moves them on its own (a
 * relative window's `until` advances to now); `filters` has the window that was
 * picked.
 */
function scopeOf(ctx: PanelContext): string {
  const { since: _since, until: _until, ...params } = ctx.params;
  return JSON.stringify({
    connection: [ctx.baseUrl, ctx.apiKey],
    surface: ctx.surface,
    sessionId: ctx.sessionId ?? null,
    settings: ctx.settings,
    filters: ctx.filters,
    params,
  });
}

/** Options for {@link usePanelData}. */
export interface UsePanelDataOptions {
  /**
   * Whether the panel may load now. Pass `false` while nobody can see it (it is
   * scrolled away or collapsed): it then starts no load, not on mount and not on
   * a refresh, and keeps the data it has. When it turns `true` the panel loads,
   * unless it already has the current data. Defaults to `true`.
   */
  active?: boolean;
}

/**
 * Run a panel's `load()` against the current context, tracking
 * `{ data, loading, error, outdated }`. Each run gets a fresh `AbortSignal` that is
 * aborted on cleanup, and superseded results are ignored so a fast filter change
 * never paints stale data. Panels without a `load` resolve immediately to
 * `undefined` (they self-fetch inside `render`).
 *
 * `revision` lets the host force a refetch (e.g. throttled live updates) without
 * changing the filters. A refresh is coalesced rather than restarted: when the
 * revision moves while this panel's previous load is still in flight for the
 * same panel, filters, surface, session, settings and collector, that load is allowed to finish
 * and exactly one more load follows it, against the latest context. Restarting
 * instead would discard every result on a backend slower than the refresh
 * cadence (the panel would never update) and pile aborted queries onto it.
 * Any other change (filters, settings, session) still aborts and reloads at once.
 * Until that load is done the previous data stays, with `outdated: true`.
 *
 * With `active: false` the panel waits: see {@link UsePanelDataOptions.active}.
 */
export function usePanelData<TData>(
  panel: PanelDefinition<TData>,
  ctx: PanelContext,
  revision = 0,
  { active = true }: UsePanelDataOptions = {},
): PanelDataState<TData> {
  const [state, setState] = useState<AsyncState<TData>>({
    data: null,
    loading: Boolean(panel.load),
    error: null,
  });
  /** The scope `state.data` was loaded for. Set together with it. */
  const [dataScope, setDataScope] = useState<string | null>(null);

  // Re-run when the resolved query, the surface/session, or the revision change.
  // Per-panel settings (ADR 0039) also key the effect so a settings change
  // (e.g. the floor-plan `cellSize`) re-runs `load` against the new value.
  const key = JSON.stringify({ params: ctx.params, settings: ctx.settings });
  // What a refresh may coalesce across, and what `outdated` compares.
  const scope = scopeOf(ctx);

  // The latest context, for the follow-up load a coalesced refresh runs.
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const activeRef = useRef(active);
  activeRef.current = active;
  const runRef = useRef<{
    panel: PanelDefinition<TData>;
    scope: string;
    controller: AbortController;
    /** A refresh arrived while this load was in flight. */
    pending: boolean;
  } | null>(null);
  /** The inputs of the newest load, or `null` when the panel has to load again. */
  const loadedRef = useRef<{
    panel: PanelDefinition<TData>;
    key: string;
    scope: string;
    revision: number;
  } | null>(null);
  const revisionRef = useRef(revision);

  useEffect(() => {
    const refreshed = revision !== revisionRef.current;
    revisionRef.current = revision;

    const loaded = loadedRef.current;
    const unchanged =
      loaded?.panel === panel &&
      loaded.key === key &&
      loaded.scope === scope &&
      loaded.revision === revision;
    // Back in view with nothing new to load.
    if (unchanged) return;

    const current = runRef.current;
    const sameTarget = current?.panel === panel && current.scope === scope;

    if (!active) {
      // Nobody is looking, so load nothing; `loadedRef` still holds the old
      // inputs, which makes the panel load once it is active again. A load that
      // is in flight may finish across a refresh, but not across a filter change.
      if (current && !(refreshed && sameTarget)) {
        current.controller.abort();
        runRef.current = null;
        loadedRef.current = null;
      }
      return;
    }

    loadedRef.current = { panel, key, scope, revision };
    if (current && sameTarget && revision !== loaded?.revision) {
      current.pending = true;
      return;
    }
    current?.controller.abort();
    runRef.current = null;

    if (!panel.load) {
      setState({ data: null, loading: false, error: null });
      return;
    }
    const load = panel.load;

    const start = () => {
      const controller = new AbortController();
      const run = { panel, scope, controller, pending: false };
      runRef.current = run;
      setState((s) => ({ ...s, loading: true, error: null }));
      const followUp = () => {
        if (!run.pending) return;
        if (activeRef.current) start();
        // Went out of view before the follow-up ran: load when it is back.
        else loadedRef.current = null;
      };
      load({ ...ctxRef.current, signal: controller.signal }).then(
        (data) => {
          if (runRef.current !== run) return;
          runRef.current = null;
          setState({ data, loading: false, error: null });
          setDataScope(scope);
          followUp();
        },
        (error: unknown) => {
          if (runRef.current !== run || controller.signal.aborted) return;
          runRef.current = null;
          setState({
            data: null,
            loading: false,
            error: error instanceof Error ? error : new Error(String(error)),
          });
          followUp();
        },
      );
    };
    start();
    // ctx is intentionally not a dep: it is rebuilt every render, so we key on
    // the stable, serialized inputs instead (and read the latest via ctxRef).
  }, [panel, key, scope, revision, active]);

  // Abort whatever is in flight on unmount.
  useEffect(
    () => () => {
      runRef.current?.controller.abort();
      runRef.current = null;
      loadedRef.current = null;
    },
    [],
  );

  return { ...state, outdated: state.data != null && dataScope !== scope };
}
