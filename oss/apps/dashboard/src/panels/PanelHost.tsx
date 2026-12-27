"use client";

import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { PanelContext, PanelDefinition, PanelSurface } from "@uptimizr/react";
import { resolvePanelSettings, specIdFromPanelId, usePanelData } from "@uptimizr/react";
import { Panel } from "@/components/Panel";
import { placeholderSize, useRememberedHeight } from "@/panels/panelHeight";
import { PanelSettingsForm } from "@/panels/PanelSettingsForm";
import { useOnScreen } from "@/panels/useOnScreen";
import { usePanelPrefs } from "@/panels/usePanelPrefs";

/** A panel this close to the viewport counts as visible and takes part in refreshes. */
const VISIBLE_MARGIN = "200px";
/**
 * A panel this close loads when it has no data yet, or only data for other filters.
 * Its height is final only once the data is there, which has to be before the panel
 * is in view: a change above the viewport is absorbed by the browser's scroll
 * anchoring, one inside it is a jump.
 */
const PRELOAD_MARGIN = "100%";

/**
 * Host for registry-driven panels (ADR 0036, extended by ADR 0039). Filters the
 * registry by the active surface and each panel's `enabled(ctx)`, then renders
 * each panel's BODY inside the shared `Panel` chrome and places it in the fixed
 * grid by `span`. Returns a fragment of grid cells so it composes inside the
 * page's existing `grid` container alongside any not-yet-migrated panels.
 *
 * A panel first loads when it is about to scroll into view, and not while it is
 * collapsed. Refetches (live updates, filter changes) touch only the panels on
 * screen; the others catch up when they come back into view. A panel whose data is
 * for the previous filters or session is dimmed and says so until the new data is in.
 *
 * Per ADR 0039 it also owns **viewer-configurable** panel state: each panel can
 * be hidden (and restored from a manage bar) and exposes its declared `settings`
 * through a "⚙" menu; both persist per surface in localStorage and thread the
 * resolved settings into each panel's `ctx.settings`.
 */
export function PanelHost({
  panels,
  ctx,
  surface,
  revision = 0,
  exclude,
  onUnpin,
}: {
  panels: PanelDefinition<unknown>[];
  ctx: PanelContext;
  surface: PanelSurface;
  /** Bump to force a refetch (e.g. throttled live updates) without changing filters. */
  revision?: number;
  /**
   * Unpin an agent-authored panel (#315), removing its stored spec. Supplied
   * only when the configured key holds `annotate`; without it, spec panels are
   * still marked as pinned but carry no unpin control.
   */
  onUnpin?: (specId: string) => void;
  /**
   * Panel ids the host must NOT render. Use this when the page mounts a catalog
   * panel's view directly at a bespoke position (e.g. Session Replay / Live
   * Presence) so it isn't rendered twice.
   */
  exclude?: readonly string[];
}) {
  const specFor = useCallback(
    (panelId: string) => panels.find((p) => p.id === panelId)?.settings,
    [panels],
  );
  const prefs = usePanelPrefs(surface, specFor);

  // Panels eligible for this surface, each paired with its resolved settings so
  // `enabled` (and later `load`/`render`) see the viewer's overrides.
  const eligible = useMemo(
    () =>
      panels
        .filter((panel) => (panel.surfaces ?? ["overview"]).includes(surface))
        .filter((panel) => !exclude?.includes(panel.id))
        .map((panel) => {
          const settings = resolvePanelSettings(panel.settings, prefs.overridesFor(panel.id));
          return { panel, panelCtx: { ...ctx, settings } as PanelContext };
        })
        .filter(({ panel, panelCtx }) => {
          if (!panel.enabled) return true;
          // A misbehaving panel (e.g. a remote one, ADR 0041) must not break the
          // whole grid: treat a throwing `enabled` gate as "not eligible".
          try {
            return panel.enabled(panelCtx);
          } catch (err) {
            console.error(`Panel "${panel.id}" enabled() threw; hiding it`, err);
            return false;
          }
        }),
    [panels, surface, ctx, prefs, exclude],
  );

  // Before hydration nothing is hidden (matches SSR); after, apply stored state.
  const visible = prefs.hydrated
    ? eligible.filter(({ panel }) => !prefs.isHidden(panel.id))
    : eligible;
  const hiddenEligible = prefs.hydrated
    ? eligible.filter(({ panel }) => prefs.isHidden(panel.id))
    : [];

  // One live region for the whole grid: a filter change updates several panels at once.
  const [updating, setUpdating] = useState<ReadonlySet<string>>(new Set());
  const onUpdating = useCallback((panelId: string, isUpdating: boolean) => {
    setUpdating((prev) => {
      if (prev.has(panelId) === isUpdating) return prev;
      const next = new Set(prev);
      if (isUpdating) next.add(panelId);
      else next.delete(panelId);
      return next;
    });
  }, []);

  return (
    <>
      <p role="status" className="sr-only">
        {updating.size > 0 ? "Updating panels…" : ""}
      </p>
      {hiddenEligible.length > 0 ? (
        <div className="lg:col-span-2">
          <HiddenPanelsBar
            hidden={hiddenEligible.map(({ panel }) => ({ id: panel.id, title: panel.title }))}
            onRestore={prefs.show}
            onRestoreAll={prefs.showAll}
          />
        </div>
      ) : null}
      {visible.map(({ panel, panelCtx }) => {
        // A spec panel (#315) is marked so it is never mistaken for a built-in,
        // and carries an unpin control when the key can actually remove it.
        const specId = specIdFromPanelId(panel.id);
        return (
          <PanelCell
            key={panel.id}
            panel={panel}
            ctx={panelCtx}
            surface={surface}
            revision={revision}
            onUpdating={onUpdating}
            onHide={() => prefs.hide(panel.id)}
            badge={specId != null ? "Pinned by agents" : undefined}
            onUnpin={specId != null && onUnpin != null ? () => onUnpin(specId) : undefined}
            settingsForm={
              panel.settings ? (
                <PanelSettingsForm
                  panelId={panel.id}
                  spec={panel.settings}
                  values={panelCtx.settings}
                  onChange={(key, value) => prefs.setSetting(panel.id, key, value)}
                  onReset={() => prefs.resetSettings(panel.id)}
                />
              ) : undefined
            }
          />
        );
      })}
    </>
  );
}

/** The "manage panels" affordance: restore individual hidden panels, or all. */
function HiddenPanelsBar({
  hidden,
  onRestore,
  onRestoreAll,
}: {
  hidden: { id: string; title: string }[];
  onRestore: (id: string) => void;
  onRestoreAll: () => void;
}) {
  return (
    <section className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-edge bg-panel/60 px-4 py-2.5 text-xs text-fg-muted">
      <span className="font-medium uppercase tracking-wide">Hidden panels ({hidden.length})</span>
      {hidden.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => onRestore(p.id)}
          className="rounded-md border border-edge px-2 py-1 text-fg transition hover:border-amber hover:text-fg-hi"
        >
          + {p.title}
        </button>
      ))}
      <button
        type="button"
        onClick={onRestoreAll}
        className="ml-auto text-fg-muted underline-offset-2 transition hover:text-amber hover:underline"
      >
        Show all
      </button>
    </section>
  );
}

function PanelCell({
  panel,
  ctx,
  surface,
  revision,
  onUpdating,
  onHide,
  settingsForm,
  badge,
  onUnpin,
}: {
  panel: PanelDefinition<unknown>;
  ctx: PanelContext;
  surface: PanelSurface;
  revision: number;
  /** Told when the visible panel starts and stops showing outdated data. */
  onUpdating: (panelId: string, isUpdating: boolean) => void;
  onHide: () => void;
  settingsForm?: ReactNode;
  badge?: string;
  onUnpin?: () => void;
}) {
  const cellRef = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(cellRef, VISIBLE_MARGIN);
  const near = useOnScreen(cellRef, PRELOAD_MARGIN);
  const [needsData, setNeedsData] = useState(true);
  const [collapsed, setCollapsed] = useState(Boolean(panel.collapsible && panel.defaultCollapsed));
  const active = (onScreen || (near && needsData)) && !collapsed;

  // While the panel is off screen its body keeps the context it last had there. A
  // body that fetches for itself (a remote panel, the variant leaderboard) would
  // otherwise query again on every live refresh, out of sight.
  const shownCtxRef = useRef<PanelContext | null>(null);
  if (active) shownCtxRef.current = ctx;
  const shownCtx = shownCtxRef.current;

  const { data, loading, error, outdated } = usePanelData(panel, ctx, revision, { active });
  const lacksData = outdated || (data == null && (loading || shownCtx == null));
  if (lacksData !== needsData) setNeedsData(lacksData);
  const subtitle = typeof panel.subtitle === "function" ? panel.subtitle(ctx) : panel.subtitle;

  // Show the "Loading…" placeholder only while there is no data to render yet:
  // the very first fetch, or a refetch that follows an error (which resets
  // `data` to null). Once a panel has data, background refreshes (live
  // `revision` bumps, filter changes) keep its last-rendered body on screen
  // instead of collapsing to a one-line placeholder and re-expanding — that
  // swap is what makes panels "jump" as the live dashboard refetches.
  // `usePanelData` keeps the previous `data` in flight, so the existing chart
  // simply stays put until new data arrives and redraws in place. Gating on
  // `data == null` (rather than a "settled once" flag) also avoids rendering a
  // panel body with null data after an error clears on the next refetch.
  const showInitialLoading = loading && Boolean(panel.load) && data == null;

  const showBody = !error && !showInitialLoading && shownCtx != null;

  const bodyRef = useRef<HTMLDivElement>(null);
  const heightKey = `${surface}:${panel.id}`;
  useRememberedHeight(heightKey, bodyRef, showBody && !collapsed);
  const placeholder = placeholderSize(heightKey, panel);

  const announce = outdated && onScreen && !collapsed;
  useEffect(() => {
    if (!announce) return;
    onUpdating(panel.id, true);
    return () => onUpdating(panel.id, false);
  }, [announce, onUpdating, panel.id]);

  return (
    <div
      ref={cellRef}
      data-panel-id={panel.id}
      className={panel.span === 2 ? "lg:col-span-2" : undefined}
    >
      <Panel
        title={panel.title}
        subtitle={subtitle}
        help={panel.help}
        collapsed={collapsed}
        onToggleCollapsed={panel.collapsible ? () => setCollapsed((c) => !c) : undefined}
        onHide={onHide}
        settings={settingsForm}
        badge={badge}
        onUnpin={onUnpin}
      >
        {error ? (
          <p className="text-sm text-fg-muted">Could not load: {error.message}</p>
        ) : showBody ? (
          <div className="relative">
            {outdated ? (
              // Laid over the body, so that marking it moves nothing.
              <p className="absolute right-0 top-0 z-10 rounded-md border border-edge bg-panel px-2 py-1 text-xs text-fg">
                Updating…
              </p>
            ) : null}
            <div ref={bodyRef} aria-busy={outdated} className={outdated ? "opacity-40" : undefined}>
              <PanelErrorBoundary panelId={panel.id}>
                {panel.render({ data, ctx: shownCtx })}
              </PanelErrorBoundary>
            </div>
          </div>
        ) : (
          <p
            className={`text-sm text-fg-muted ${placeholder.className ?? ""}`}
            style={placeholder.style}
          >
            Loading…
          </p>
        )}
      </Panel>
    </div>
  );
}

/**
 * Isolates a single panel's render so a throwing body (e.g. a remote panel from
 * ADR 0041) shows an inline error inside its own chrome instead of crashing the
 * whole grid. Keyed by `panelId` so a panel that starts rendering cleanly after
 * a filter change recovers from a prior error.
 */
class PanelErrorBoundary extends Component<
  { panelId: string; children: ReactNode },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error) {
    console.error(`Panel "${this.props.panelId}" failed to render`, error);
  }

  override componentDidUpdate(prev: { panelId: string }) {
    if (prev.panelId !== this.props.panelId && this.state.error) {
      this.setState({ error: null });
    }
  }

  override render() {
    if (this.state.error) {
      return <p className="text-sm text-fg-muted">Could not render: {this.state.error.message}</p>;
    }
    return this.props.children;
  }
}
