import { useRef, useState } from "react";
import { splitTracks } from "../layout";

/**
 * A draggable border between two panels in a CSS grid (see splitTracks in
 * layout.ts). It sits in its own grid track between the panels, and reports
 * the share of the space the first panel should get.
 *
 * - Drag it with the mouse (or a finger/pen: pointer events cover all three).
 * - Or focus it with Tab and use the arrow keys (Shift for bigger steps);
 *   Home/End go to the smallest/largest allowed size.
 * - Double-click it to go back to the default size.
 *
 * `minBefore`/`minAfter` are the smallest sizes in pixels the panels may be
 * dragged to, so neither can be squeezed into uselessness.
 *
 * While dragging, the grid's style is set directly and `onChange` is called
 * only on release. Re-rendering the app (a library of hundreds of rows) on
 * every pointer move would make the border lag behind the pointer.
 */
export function Splitter({
  direction,
  share,
  defaultShare,
  minBefore,
  minAfter,
  label,
  onChange,
}: {
  /** "columns": a vertical border between panels side by side. "rows": a horizontal one between stacked panels. */
  direction: "columns" | "rows";
  share: number;
  defaultShare: number;
  minBefore: number;
  minAfter: number;
  /** What it resizes, for screen readers, e.g. "Resize the library". */
  label: string;
  onChange: (share: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  /** The share while dragging, applied to the grid but not yet saved. */
  const live = useRef<number | null>(null);
  const horizontal = direction === "columns";

  /** The space the two panels share (the grid's content box minus this splitter), in pixels. */
  const measure = () => {
    const el = ref.current!;
    const grid = el.parentElement!;
    const r = grid.getBoundingClientRect();
    const cs = getComputedStyle(grid);
    const start = horizontal ? r.left + parseFloat(cs.paddingLeft) : r.top + parseFloat(cs.paddingTop);
    const full = horizontal
      ? r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
      : r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const self = horizontal ? el.offsetWidth : el.offsetHeight;
    return { start: start + self / 2, space: Math.max(1, full - self) };
  };

  /** Keep both panels at least their minimum size (when there's room for both). */
  const clamp = (value: number, space: number) => {
    const lo = Math.min(minBefore / space, 0.5);
    const hi = Math.max(1 - minAfter / space, 0.5);
    return Math.min(hi, Math.max(lo, value));
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    // Capture: the pointer keeps talking to the splitter even when it moves
    // faster than the border, or over the Spotify player's iframe.
    ref.current!.setPointerCapture(e.pointerId);
    setDragging(true);
    document.body.classList.add(horizontal ? "resizing-columns" : "resizing-rows");
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const { start, space } = measure();
    const pos = (horizontal ? e.clientX : e.clientY) - start;
    live.current = clamp(pos / space, space);
    const grid = ref.current!.parentElement!;
    grid.style[horizontal ? "gridTemplateColumns" : "gridTemplateRows"] = splitTracks(live.current);
  };
  const stop = () => {
    if (!dragging) return;
    setDragging(false);
    document.body.classList.remove("resizing-columns", "resizing-rows");
    if (live.current != null) onChange(live.current);
    live.current = null;
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const { space } = measure();
    const step = e.shiftKey ? 0.1 : 0.02;
    const back = horizontal ? "ArrowLeft" : "ArrowUp";
    const forward = horizontal ? "ArrowRight" : "ArrowDown";
    let next: number | null = null;
    if (e.key === back) next = share - step;
    else if (e.key === forward) next = share + step;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = 1;
    if (next == null) return;
    e.preventDefault();
    onChange(clamp(next, space));
  };

  return (
    <div
      ref={ref}
      className={`splitter splitter-${direction} ${dragging ? "dragging" : ""}`}
      role="separator"
      // A separator between columns is a vertical line, and vice versa.
      aria-orientation={horizontal ? "vertical" : "horizontal"}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(share * 100)}
      tabIndex={0}
      title={`${label}: drag, or use the arrow keys. Double-click to reset.`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onDoubleClick={() => onChange(defaultShare)}
      onKeyDown={onKeyDown}
    />
  );
}
