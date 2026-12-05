import type { ListKey } from "./setModel";

/**
 * Which rows are selected in the set or one of its sublists. Only one list
 * has a selection at a time: clicking in another list starts over there.
 * The rules are the usual Windows ones, as in the library:
 * click = just this row, Ctrl/Cmd+click = toggle it, Shift+click = range from
 * the anchor, Ctrl+Shift+click = add that range.
 */
export interface RowSelection {
  list: ListKey | null;
  uids: Set<string>;
  /** Where Shift-ranges start. */
  anchor: string | null;
  /** The row clicked last: "the selected track" for suggestions and inserts. */
  cursor: string | null;
}

export const emptySelection: RowSelection = { list: null, uids: new Set(), anchor: null, cursor: null };

export const selectOnly = (list: ListKey, uids: string[]): RowSelection => ({
  list,
  uids: new Set(uids),
  anchor: uids[0] ?? null,
  cursor: uids.at(-1) ?? null,
});

/** `order`: the list's visible rows, top to bottom. */
export function clickSelect(
  sel: RowSelection,
  list: ListKey,
  order: string[],
  uid: string,
  mods: { ctrl: boolean; shift: boolean },
): RowSelection {
  const same = sel.list === list;
  const current = same ? sel.uids : new Set<string>();
  const anchor = same ? sel.anchor : null;
  if (mods.shift) {
    const from = anchor && order.includes(anchor) ? anchor : uid;
    const [i, j] = [order.indexOf(from), order.indexOf(uid)];
    const range = order.slice(Math.min(i, j), Math.max(i, j) + 1);
    return { list, uids: new Set(mods.ctrl ? [...current, ...range] : range), anchor: from, cursor: uid };
  }
  if (mods.ctrl) {
    const next = new Set(current);
    if (next.has(uid)) next.delete(uid);
    else next.add(uid);
    return { list, uids: next, anchor: uid, cursor: uid };
  }
  return selectOnly(list, [uid]);
}
