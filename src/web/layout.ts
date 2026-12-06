import { useCallback, useState } from "react";

/**
 * The panel sizes you set by dragging the borders between panels, kept in the
 * browser's localStorage so they survive a reload. Each is the share (0–1) of
 * the space that the first panel gets; the second panel gets the rest:
 *
 * - library: library width, beside the set and sublists (library shown)
 * - stacked: set height, above the sublists (library shown)
 * - wide:    set width, beside the sublists (library hidden)
 *
 * Shares rather than pixels, so a layout still fits after the window is resized.
 */
export interface Layout {
  library: number;
  stacked: number;
  wide: number;
}

/** The sizes before any dragging (and after a double-click on a border). */
export const DEFAULT_LAYOUT: Layout = { library: 0.535, stacked: 0.5, wide: 0.5 };

const KEY = "layout";

function load(): Layout {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Layout>;
    const ok = (v: unknown): v is number => typeof v === "number" && v > 0 && v < 1;
    return {
      library: ok(stored.library) ? stored.library : DEFAULT_LAYOUT.library,
      stacked: ok(stored.stacked) ? stored.stacked : DEFAULT_LAYOUT.stacked,
      wide: ok(stored.wide) ? stored.wide : DEFAULT_LAYOUT.wide,
    };
  } catch {
    return DEFAULT_LAYOUT; // unreadable: start from the defaults
  }
}

/** The stored layout, and a setter that changes one size and saves. */
export function useLayout(): [Layout, (part: keyof Layout, share: number) => void] {
  const [layout, setLayout] = useState(load);
  const set = useCallback((part: keyof Layout, share: number) => {
    setLayout((prev) => {
      const next = { ...prev, [part]: share };
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  return [layout, set];
}

/** CSS grid tracks for two panels with a splitter between them. */
export const splitTracks = (share: number) => `minmax(0, ${share}fr) var(--splitter) minmax(0, ${1 - share}fr)`;
