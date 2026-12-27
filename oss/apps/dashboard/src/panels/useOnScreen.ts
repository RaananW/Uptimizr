"use client";

import { useEffect, useState, type RefObject } from "react";

/**
 * How far outside the viewport an element already counts as on screen, so a panel
 * has started loading by the time it scrolls into view.
 */
const MARGIN_PX = 200;

/**
 * Whether the referenced element is on screen, or about to be. `false` until the
 * first measurement, so nothing off screen is loaded on mount. A browser without
 * `IntersectionObserver` counts every element as on screen.
 */
export function useOnScreen(ref: RefObject<Element | null>): boolean {
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") {
      setOnScreen(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => setOnScreen(entries.at(-1)!.isIntersecting),
      { rootMargin: `${MARGIN_PX}px 0px` },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return onScreen;
}
