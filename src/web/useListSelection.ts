import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Multi-selection for a list, following the conventions of Windows Explorer
 * (and most desktop apps):
 *
 * Mouse
 * - Click: select just that item.
 * - Ctrl+click (Cmd+click on a Mac): add or remove that item, keep the rest.
 * - Shift+click: select the range from the *anchor* (the last item clicked
 *   without Shift) to this item, replacing the selection.
 * - Ctrl+Shift+click: add that range to the existing selection.
 *
 * Keyboard (when the list has focus)
 * - ↑/↓, Home/End, Page Up/Down: move the cursor and select just that item.
 * - Shift + those keys: extend the selection from the anchor to the cursor.
 * - Ctrl + those keys: move the cursor without changing the selection.
 * - Ctrl+Space: toggle the item under the cursor. Space: select just it.
 * - Ctrl+A: select everything. Esc: clear the selection.
 *
 * The *cursor* is the item with keyboard focus (drawn with an outline); the
 * *anchor* is where Shift-ranges start. Ranges follow the list's current
 * order, so they respect whatever sorting and filtering is shown.
 *
 * `ids` must be the visible items in display order.
 */
export function useListSelection(ids: string[], resetKey: unknown) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // A different playlist means a different list: start with nothing selected.
  useEffect(() => {
    setSelected(new Set());
    setAnchor(null);
    setCursor(null);
  }, [resetKey]);

  const range = useCallback(
    (from: string | null, to: string): string[] => {
      const i = from ? ids.indexOf(from) : -1;
      const j = ids.indexOf(to);
      if (i < 0 || j < 0) return [to];
      return ids.slice(Math.min(i, j), Math.max(i, j) + 1);
    },
    [ids],
  );

  const scrollIntoView = (id: string) =>
    document.getElementById(`row-${id}`)?.scrollIntoView({ block: "nearest" });

  /** Mouse click on an item. */
  const onItemClick = (e: React.MouseEvent, id: string) => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.shiftKey) {
      const from = anchor ?? id;
      if (!anchor) setAnchor(id);
      const r = range(from, id);
      setSelected((prev) => new Set(ctrl ? [...prev, ...r] : r));
    } else if (ctrl) {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      setAnchor(id);
    } else {
      setSelected(new Set([id]));
      setAnchor(id);
    }
    setCursor(id);
    // Keep keyboard focus on the list so arrow keys work right after a click.
    listRef.current?.focus({ preventScroll: true });
  };

  /** Shift+click would otherwise also select text across the rows. */
  const onItemMouseDown = (e: React.MouseEvent) => {
    if (e.shiftKey) e.preventDefault();
  };

  /** Keyboard handling for the focused list. Returns true if the key was used. */
  const onKeyDown = (e: React.KeyboardEvent): boolean => {
    if (!ids.length) return false;
    const ctrl = e.ctrlKey || e.metaKey;
    const cur = cursor ? ids.indexOf(cursor) : -1;
    const page = 10;
    let target: number | null = null;
    switch (e.key) {
      case "ArrowDown":
        target = Math.min(ids.length - 1, cur + 1);
        break;
      case "ArrowUp":
        target = cur < 0 ? 0 : Math.max(0, cur - 1);
        break;
      case "PageDown":
        target = Math.min(ids.length - 1, Math.max(cur, 0) + page);
        break;
      case "PageUp":
        target = Math.max(0, cur - page);
        break;
      case "Home":
        target = 0;
        break;
      case "End":
        target = ids.length - 1;
        break;
      case "a":
      case "A":
        if (!ctrl) return false;
        setSelected(new Set(ids));
        e.preventDefault();
        return true;
      case " ":
        if (!cursor) return false;
        if (ctrl) {
          setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(cursor)) next.delete(cursor);
            else next.add(cursor);
            return next;
          });
        } else setSelected(new Set([cursor]));
        setAnchor(cursor);
        e.preventDefault();
        return true;
      case "Escape":
        setSelected(new Set());
        return true;
      default:
        return false;
    }
    e.preventDefault(); // stop the page from scrolling as well
    const id = ids[target]!;
    setCursor(id);
    if (e.shiftKey) {
      const from = anchor ?? cursor ?? id;
      if (!anchor) setAnchor(from);
      const r = range(from, id);
      setSelected((prev) => new Set(ctrl ? [...prev, ...r] : r));
    } else if (!ctrl) {
      setSelected(new Set([id]));
      setAnchor(id);
    }
    scrollIntoView(id);
    return true;
  };

  /** Selected IDs in display order (hidden-by-filter items are left out). */
  const selectedInOrder = ids.filter((id) => selected.has(id));

  return {
    selected,
    selectedInOrder,
    cursor,
    listRef,
    onItemClick,
    onItemMouseDown,
    onKeyDown,
    clear: () => setSelected(new Set()),
    /** Select just this item (used when a drag starts on an unselected row). */
    selectOnly: (id: string) => {
      setSelected(new Set([id]));
      setAnchor(id);
      setCursor(id);
    },
  };
}
