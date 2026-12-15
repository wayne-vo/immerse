import { useSyncExternalStore } from "react";

/**
 * Which layout fits the screen:
 *  - desktop: mouse and enough room → Lightroom Classic layout (panels left and right, filmstrip)
 *  - tablet:  touch (iPad) or a narrow window → Lightroom-for-iPad layout (tool rail on the right)
 *  - phone:   small screen (iPhone) → image on top, tools at the bottom
 */
export type Layout = "desktop" | "tablet" | "phone";

function compute(): Layout {
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (w < 700 || h < 480) return "phone";
  if (matchMedia("(pointer: coarse)").matches || w < 1100) return "tablet";
  return "desktop";
}

let current: Layout = typeof window === "undefined" ? "desktop" : compute();
const subs = new Set<() => void>();
if (typeof window !== "undefined") {
  const update = () => {
    const n = compute();
    if (n !== current) {
      current = n;
      subs.forEach((f) => f());
    }
  };
  window.addEventListener("resize", update);
  matchMedia("(pointer: coarse)").addEventListener?.("change", update);
}

export function useLayout(): Layout {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => current,
  );
}

export const isTouch = () => typeof window !== "undefined" && matchMedia("(pointer: coarse)").matches;
