"use client";

import { useEffect, useState, type RefObject } from "react";

/**
 * Whether the referenced element is on screen, or within `margin` (a CSS length or
 * a percentage of the viewport height) above or below it. `false` until the
 * first measurement, so nothing off screen is loaded on mount. A browser without
 * `IntersectionObserver` counts every element as on screen.
 */
export function useOnScreen(ref: RefObject<Element | null>, margin: string): boolean {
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
      { rootMargin: `${margin} 0px` },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, margin]);
  return onScreen;
}
