"use client";

import { useEffect, type RefObject } from "react";
import type { PanelDefinition } from "@uptimizr/react";

/** The body height each panel last had, by surface and panel id, until the page reloads. */
const lastHeights = new Map<string, number>();

/**
 * Remember how tall a panel's body is while it shows data, so its placeholder is
 * just as tall the next time (a session opened and closed again, a panel restored).
 */
export function useRememberedHeight(
  key: string,
  ref: RefObject<HTMLElement | null>,
  shown: boolean,
) {
  useEffect(() => {
    const element = ref.current;
    if (!shown || !element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (element.offsetHeight > 0) lastHeights.set(key, element.offsetHeight);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [key, ref, shown]);
}

/**
 * The space to hold for a panel that has no data yet, so the page doesn't jump when
 * the data arrives. A panel seen before gets its last height. For the others it is
 * what panels of that kind usually need: a full-width canvas panel is a 16:9 scene,
 * a half-width one a square map, and most of the rest are short tables.
 */
export function placeholderSize(
  key: string,
  panel: Pick<PanelDefinition<unknown>, "clientOnly" | "span">,
): { className?: string; style?: { minHeight: number } } {
  const last = lastHeights.get(key);
  if (last != null) return { style: { minHeight: last } };
  if (panel.clientOnly) return { className: panel.span === 2 ? "aspect-video" : "min-h-88" };
  return { className: "min-h-28" };
}
