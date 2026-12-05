import { useEffect, useRef, useState } from "react";
import type { ListKey } from "./setModel";

/**
 * Pointer-based dragging for the set and its sublists.
 *
 * Why not the browser's built-in drag and drop: it can't show our own
 * insertion line smoothly, and it fights with click-to-select. Why not a
 * sortable library: we need to move a multi-selection, between several lists,
 * and whole sections as blocks. So this hook only follows the pointer; the
 * panel decides what is under it (`hitTest`) and what a drop does (`onDrop`).
 *
 * A drag starts after the pointer moves 4 px with the button down, so a plain
 * click still selects. Esc cancels.
 */

export type DragPayload =
  | { kind: "tracks"; list: ListKey; uids: string[]; label: string }
  | { kind: "group"; groupId: string; label: string };

export interface DropTarget {
  /** list: into the set or a sublist; new: onto "+ New sublist"; sublists: a whole group among the sublists. */
  kind: "list" | "new" | "sublists";
  list?: ListKey;
  index?: number;
  section?: string | null;
  position?: number;
  /** Where to draw the insertion line (viewport coordinates). */
  line?: { top: number; left: number; width: number };
}

export interface DragState {
  payload: DragPayload;
  x: number;
  y: number;
  target: DropTarget | null;
}

const THRESHOLD = 4;
/** How close to a scrolling column's top/bottom edge the pointer must be to scroll it. */
const EDGE = 48;

export function useRowDrag(opts: {
  hitTest: (x: number, y: number, payload: DragPayload) => DropTarget | null;
  onDrop: (payload: DragPayload, target: DropTarget) => void;
}) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const pending = useRef<{ x: number; y: number; make: () => DragPayload | null } | null>(null);
  const active = useRef<DragState | null>(null);
  // The latest callbacks, so the window listeners (added once) never go stale.
  const latest = useRef(opts);
  latest.current = opts;

  useEffect(() => {
    const update = (next: DragState | null) => {
      active.current = next;
      setDrag(next);
    };
    const finish = () => {
      pending.current = null;
      if (active.current) {
        document.body.classList.remove("row-dragging");
        // The pointerup that ends a drag is followed by a click on the row
        // under it; swallow that so it doesn't change the selection.
        const swallow = (e: MouseEvent) => {
          e.stopPropagation();
          e.preventDefault();
        };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      }
      update(null);
    };

    const onMove = (e: PointerEvent) => {
      const p = pending.current;
      if (!active.current) {
        if (!p || Math.hypot(e.clientX - p.x, e.clientY - p.y) < THRESHOLD) return;
        const payload = p.make();
        pending.current = null;
        if (!payload) return;
        document.body.classList.add("row-dragging");
        window.getSelection()?.removeAllRanges();
        update({ payload, x: e.clientX, y: e.clientY, target: null });
      }
      autoScroll(e.clientX, e.clientY);
      const payload = active.current!.payload;
      update({ payload, x: e.clientX, y: e.clientY, target: latest.current.hitTest(e.clientX, e.clientY, payload) });
    };
    const onUp = () => {
      const d = active.current;
      if (d?.target) latest.current.onDrop(d.payload, d.target);
      finish();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && active.current) {
        e.preventDefault();
        finish();
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  /**
   * Call from a row's or header's onPointerDown. `make` runs when the drag
   * actually starts (so a plain click doesn't change the selection twice);
   * return null to cancel.
   */
  const begin = (e: React.PointerEvent, make: () => DragPayload | null) => {
    if (e.button !== 0) return;
    // Buttons, name fields and links inside a row keep their own behaviour.
    if ((e.target as HTMLElement).closest("button, input, select, a, textarea")) return;
    pending.current = { x: e.clientX, y: e.clientY, make };
  };

  return { drag, begin };
}

/** While dragging near the top or bottom edge of a scrolling column, scroll it. */
function autoScroll(x: number, y: number) {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-scroll]");
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (y < r.top + EDGE) el.scrollBy(0, -14);
  else if (y > r.bottom - EDGE) el.scrollBy(0, 14);
}
