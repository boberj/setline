import { useEffect, useMemo, useRef, useState } from "react";
import { formatDuration, harmonicSort, suggestNext, transition, type EnergyDirection } from "../../shared/music";
import type { LookupProgress, SetDetail, SetSummary, TrackView } from "../../shared/types";
import { isRemove, NEW_SUBLIST, type AddRequest, type ListRequest, type ListSummary } from "../addRequest";
import { api } from "../api";
import { splitTracks } from "../layout";
import { PREVIEW_LEAD_MS, usePlayer } from "../player";
import { clickSelect, emptySelection, selectOnly, type RowSelection } from "../rowSelection";
import {
  addToSublist,
  createSublist,
  deleteSublist,
  findGroup,
  fromDetail,
  insertTracks,
  keyboardMove,
  listEntries,
  moveGroup,
  moveTracks,
  newGroupId,
  removeEntry,
  removeTrackFrom,
  reuseUids,
  sectionRange,
  SET,
  snapOutsideSections,
  sublists,
  toSaveBody,
  ungroup,
  updateGroup,
  withEntries,
  type Entry,
  type Group,
  type ListKey,
  type SetModel,
} from "../setModel";
import { isTrackDrag, takeDraggedTracks } from "../trackDrag";
import { useRowDrag, type DragPayload, type DropTarget } from "../useRowDrag";
import { artistLine, EnergyMeter, KeyBadge, TransitionInfo } from "./bits";
import { CurveChart } from "./CurveChart";
import { PlayButton, usePlayTrack } from "./PlayerBar";
import { Splitter } from "./Splitter";
import { TagChips } from "./Tags";
import { DeleteSublistDialog, GroupName, Sublists, type RowHandlers } from "./Sublists";

/**
 * The set: its running order, and (with the library hidden) its sublists.
 *
 * - Select tracks like in the library (click, Shift/Ctrl+click) and drag them
 *   from anywhere on the row: within the set, into a section, into a sublist,
 *   or onto "+ New sublist". Alt+↑/↓ moves the selection from the keyboard.
 * - A sublist dragged into the set becomes a section: a named block that moves
 *   as one, can be collapsed, and is ungrouped back into plain tracks.
 * - Between every pair of tracks you see how well they mix: key relation on the
 *   Camelot wheel, the tempo change needed, and the energy step.
 * - The selected track drives "Suggest next" (library shown) and is where new
 *   tracks from the library are inserted after.
 * - "Push to Spotify" saves the set (sections included) as a private playlist.
 */

const EMPTY: SetModel = { entries: [], groups: [] };

export function SetPanel({
  version,
  library,
  wide,
  split,
  onSplitChange,
  pendingAdd,
  onPendingHandled,
  onSelectionChange,
  onTrackIdsChange,
  onListsChange,
  beatport,
  bump,
  onBeatportLost,
}: {
  version: number;
  /** All synced tracks: the pool for suggestions. */
  library: TrackView[];
  /** Library hidden: the set takes the left half and sublists the right. */
  wide: boolean;
  /** Share of the space the set gets (width when wide, height when stacked); the sublists get the rest. */
  split: number;
  onSplitChange: (share: number) => void;
  /** What the library asked for: add tracks somewhere, or remove one (handled here, then cleared). */
  pendingAdd: ListRequest | null;
  onPendingHandled: () => void;
  onSelectionChange: (track: TrackView | null) => void;
  onTrackIdsChange: (ids: Set<string>) => void;
  /** The set and its sublists with their tracks, for the library's "add to" menu (null: no set yet). */
  onListsChange: (lists: ListSummary[] | null) => void;
  /** Logged in to Beatport: offer "Look up on Beatport" for the set's tracks. */
  beatport: boolean;
  /** Reload data everywhere (after a lookup changed it). */
  bump: () => void;
  /** A Beatport lookup found the login no longer works: refresh the status. */
  onBeatportLost: () => void;
}) {
  const [sets, setSets] = useState<SetSummary[]>([]);
  const [setId, setSetId] = useState<number | null>(() => Number(localStorage.getItem("currentSet")) || null);
  const [detail, setDetail] = useState<SetDetail | null>(null);
  const [model, setModel] = useState<SetModel>(EMPTY);
  const [sel, setSel] = useState<RowSelection>(emptySelection);
  const [direction, setDirection] = useState<EnergyDirection>("any");
  const [undo, setUndo] = useState<SetModel | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [listMessage, setListMessage] = useState<string | null>(null);
  const [pushing, setPushing] = useState(false);
  const [pushingGroup, setPushingGroup] = useState<string | null>(null);
  /** Progress of a Beatport lookup started here. */
  const [beatportProgress, setBeatportProgress] = useState<LookupProgress | null>(null);
  /** While library tracks are dragged over the set: where they'd land. */
  const [libDrop, setLibDrop] = useState<DropTarget | null>(null);
  /** The sublist whose "what about its tracks?" question is open. */
  const [deleting, setDeleting] = useState<string | null>(null);
  /** A name field to focus (a list just created). */
  const [focusGroup, setFocusGroup] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  // Event handlers registered once (the drag hook) read the latest values here.
  const modelRef = useRef(model);
  modelRef.current = model;
  const selRef = useRef(sel);
  selRef.current = sel;
  // Saves run one after another, so a push always sees the latest save.
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());

  const entries = model.entries;
  const lists = sublists(model);

  // Load the list of sets, and the current set's contents.
  useEffect(() => {
    api<SetSummary[]>("/api/sets")
      .then((list) => {
        setSets(list);
        // Nothing chosen yet: open the most recently edited set.
        if (list[0]) setSetId((current) => current ?? list[0]!.id);
      })
      .catch(() => undefined);
  }, [version, detail?.updatedAt]);

  useEffect(() => {
    setSel(emptySelection);
    setUndo(null);
    setListMessage(null);
  }, [setId]);

  useEffect(() => {
    if (setId == null) {
      setDetail(null);
      setModel(EMPTY);
      return;
    }
    localStorage.setItem("currentSet", String(setId));
    api<SetDetail>(`/api/sets/${setId}`)
      .then((d) => {
        setDetail(d);
        // Keep rows' identities where possible so a reload doesn't drop the selection.
        setModel((prev) => reuseUids(prev, fromDetail(d)));
      })
      .catch(() => setSetId(null));
  }, [setId, version]);

  /** "The selected track": the last clicked set row, else the set's last track. */
  const selectedEntry =
    (sel.list === SET ? entries.find((e) => e.uid === sel.cursor) : undefined) ?? entries.at(-1) ?? null;

  useEffect(() => onSelectionChange(selectedEntry?.track ?? null), [selectedEntry?.track]); // eslint-disable-line react-hooks/exhaustive-deps
  // Tracks in the set or any of its sublists count as used: the library dims them.
  const usedIds = useMemo(
    () => new Set([...model.entries, ...sublists(model).flatMap((g) => g.entries)].map((e) => e.track.id)),
    [model],
  );
  useEffect(() => onTrackIdsChange(usedIds), [usedIds]); // eslint-disable-line react-hooks/exhaustive-deps
  const listSummaries = useMemo<ListSummary[] | null>(
    () =>
      setId == null
        ? null
        : [
            { key: SET, name: detail?.name ?? "Set", trackIds: new Set(model.entries.map((e) => e.track.id)) },
            ...sublists(model).map((g) => ({ key: g.id, name: g.name, trackIds: new Set(g.entries.map((e) => e.track.id)) })),
          ],
    [model, setId, detail?.name],
  );
  useEffect(() => onListsChange(listSummaries), [listSummaries]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Apply a change locally right away, and save it to the server in the background (in order). */
  const save = (next: SetModel) => {
    setModel(next);
    modelRef.current = next;
    if (setId == null) return;
    const id = setId;
    saveChain.current = saveChain.current
      .then(() => api<SetDetail>(`/api/sets/${id}`, { method: "PUT", body: toSaveBody(next) }))
      .then((d) => setDetail(d))
      .catch((e: Error) => setMessage(e.message));
  };

  const createSet = async (name: string, trackIds: string[] = []) => {
    const d = await api<SetDetail>("/api/sets", { body: { name, trackIds } });
    setModel(fromDetail(d));
    setSetId(d.id);
    return d;
  };

  /**
   * Insert library tracks after the selected set track (joining its section),
   * or at a drop position. Bulk adds skip tracks already in the set. With no
   * set yet, a new one is created (named after the playlist when a whole
   * playlist is added).
   */
  const insert = async ({ tracks, skipExisting, setName, position }: AddRequest, section?: string | null) => {
    // A bulk add skips tracks already used, in the set or a sublist.
    const present = new Set(skipExisting ? usedIds : []);
    const toAdd = tracks.filter((t) => {
      if (present.has(t.id)) return false;
      if (skipExisting) present.add(t.id); // also drops repeats within the request
      return true;
    });
    const skipped = tracks.length - toAdd.length;
    if (!toAdd.length) {
      setMessage(
        tracks.length === 1 ? "That track is already in the set." : `All ${tracks.length} tracks are already in the set or its sublists.`,
      );
      return;
    }
    const summary =
      tracks.length > 1
        ? `Added ${toAdd.length} track${toAdd.length === 1 ? "" : "s"}${skipped ? ` (${skipped} already in the set or its sublists were skipped)` : ""}.`
        : null;
    if (setId == null) {
      await createSet(setName ?? "New set", toAdd.map((t) => t.id));
      setMessage(summary);
      return;
    }
    const after = selectedEntry ? entries.indexOf(selectedEntry) + 1 : entries.length;
    const at = position ?? after;
    const sec = section !== undefined ? section : position == null ? (selectedEntry?.section ?? null) : null;
    const next = insertTracks(modelRef.current, toAdd, at, sec);
    // Select the last added track, so the next add continues after it.
    setSel(selectOnly(SET, [next.entries[at + toAdd.length - 1]!.uid]));
    setMessage(summary);
    save(next);
  };

  /**
   * A request from an "add to" menu (the library's, or a sublist row's): add
   * to the set or a sublist (maybe a new one), or remove a track from one.
   */
  const handleRequest = async (r: ListRequest) => {
    const m = modelRef.current;
    if (isRemove(r)) {
      save(removeTrackFrom(m, r.from, r.remove));
      return;
    }
    const to = r.to ?? SET;
    if (to === SET) return insert(r);
    if (setId == null) return; // sublists belong to a set
    if (to === NEW_SUBLIST) {
      const id = newGroupId();
      setFocusGroup(id); // so you can name it straight away
      save(addToSublist(m, { newList: id }, r.tracks, 0));
      return;
    }
    const list = findGroup(m, to);
    if (list) save(addToSublist(m, to, r.tracks, list.entries.length)); // at the end of the list
  };

  // Handle requests coming from the library table.
  useEffect(() => {
    if (!pendingAdd) return;
    void handleRequest(pendingAdd);
    onPendingHandled();
  }, [pendingAdd]); // eslint-disable-line react-hooks/exhaustive-deps

  // -------------------------------------------------------------------------
  // Where would a drop land? (Pointer drags within the set and sublists, and
  // the library's native drags.) Rows mark themselves with data-row and
  // data-index; lists with data-list; see the markup below.
  // -------------------------------------------------------------------------

  const hitTest = (x: number, y: number, payload: DragPayload | { kind: "library" }): DropTarget | null => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!el) return null;
    const m = modelRef.current;

    if (payload.kind === "group") {
      if (el.closest('[data-zone="set"]')) {
        const zone = listRef.current;
        if (!zone) return null;
        const index = snapOutsideSections(m.entries, rowIndexAt(zone, y));
        return { kind: "list", list: SET, index, section: null, line: lineAt(zone, index, null) };
      }
      const col = el.closest<HTMLElement>('[data-zone="sublists"]');
      if (!col) return null;
      const cards = [...col.querySelectorAll<HTMLElement>("[data-card]")];
      let position = cards.findIndex((c) => {
        const r = c.getBoundingClientRect();
        return y < r.top + r.height / 2;
      });
      if (position < 0) position = cards.length;
      const anchor = cards[position] ?? cards.at(-1) ?? col.querySelector<HTMLElement>('[data-drop="new"]')!;
      const r = anchor.getBoundingClientRect();
      const top = cards[position] ? r.top - 6 : r.bottom + 5;
      return { kind: "sublists", position, line: { top, left: r.left, width: r.width } };
    }

    // Tracks (from the set, a list or the library) onto "+ New sublist".
    if (el.closest('[data-drop="new"]')) return { kind: "new" };

    let zone = el.closest<HTMLElement>("[data-list]");
    // Anywhere else over the set column (its header, the curves, …) means "at the end of the set".
    if (!zone && el.closest('[data-zone="set"]')) zone = listRef.current;
    if (!zone) return null;
    const list = zone.dataset.list!;
    let index = rowIndexAt(zone, y);
    let section: string | null = null;
    if (list === SET) {
      const box = el.closest<HTMLElement>("[data-section]");
      const head = el.closest<HTMLElement>("[data-section-head]");
      if (box) {
        const range = sectionRange(m.entries, box.dataset.section!)!;
        const hr = head?.getBoundingClientRect();
        if (hr && y < hr.top + hr.height / 2) index = range[0]; // top half of a section header: just before the section
        else {
          section = box.dataset.section!;
          index = Math.min(Math.max(index, range[0]), range[1]);
        }
      } else {
        // Between two tracks of one section (e.g. over the transition line): join it, never split it.
        const before = m.entries[index - 1]?.section;
        if (before && m.entries[index]?.section === before) section = before;
      }
    }
    return { kind: "list", list, index, section, line: lineAt(zone, index, section) };
  };

  const onDrop = (payload: DragPayload, target: DropTarget) => {
    const m = modelRef.current;
    let next = m;
    if (payload.kind === "tracks") {
      if (target.kind === "new") {
        const id = newGroupId();
        next = moveTracks(m, payload.list, payload.uids, { newList: id }, 0);
        setFocusGroup(id);
        setSel(selectOnly(id, payload.uids));
      } else if (target.kind === "list") {
        next = moveTracks(m, payload.list, payload.uids, target.list!, target.index!, target.section ?? null);
        setSel(selectOnly(target.list!, payload.uids));
      }
    } else if (target.kind === "list") {
      next = moveGroup(m, payload.groupId, { list: "set", index: target.index! });
    } else if (target.kind === "sublists") {
      next = moveGroup(m, payload.groupId, { list: "sublists", position: target.position! });
    }
    if (next !== m) {
      setUndo(null);
      save(next);
    }
  };

  const { drag, begin } = useRowDrag({ hitTest, onDrop });

  // Library tracks dragged in with the browser's own drag and drop.
  const onPanelDragOver = (e: React.DragEvent) => {
    if (!isTrackDrag(e)) return; // not ours (e.g. a file from the desktop): don't accept it
    const zone = listRef.current;
    const overSet = (e.target as HTMLElement).closest('[data-zone="set"]');
    const t =
      hitTest(e.clientX, e.clientY, { kind: "library" }) ??
      // Anywhere else over the set's half: at the end of the set.
      (overSet && zone ? { kind: "list" as const, list: SET, index: entries.length, section: null, line: lineAt(zone, entries.length, null) } : null);
    if (!t) {
      // Over the sublists' empty space or headers: no drop here.
      if (libDrop) setLibDrop(null);
      return;
    }
    e.preventDefault(); // this is what tells the browser a drop is allowed here
    e.dataTransfer.dropEffect = "copy";
    if (t.kind !== libDrop?.kind || t.list !== libDrop?.list || t.index !== libDrop?.index || t.section !== libDrop?.section) setLibDrop(t);
  };
  const onPanelDragLeave = (e: React.DragEvent) => {
    // dragleave also fires when moving between children; only clear when truly leaving the panel.
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setLibDrop(null);
  };
  const onPanelDrop = (e: React.DragEvent) => {
    if (!isTrackDrag(e)) return;
    e.preventDefault();
    const tracks = takeDraggedTracks();
    const t = libDrop;
    setLibDrop(null);
    if (tracks?.length && t && (t.kind === "new" || (t.kind === "list" && t.list !== SET))) {
      addLibraryToSublist(tracks, t);
      return;
    }
    // Like the "Add selected" button: a multi-track drag skips tracks already in
    // the set; dragging a single track adds it even if it's there (repeats are allowed).
    if (tracks?.length) void insert({ tracks, skipExisting: tracks.length > 1, position: t?.index ?? entries.length }, t?.section ?? null);
  };

  /**
   * Library tracks dropped on a sublist or on "+ New sublist". As with the set,
   * a multi-track drag skips tracks already in that list.
   */
  const addLibraryToSublist = (tracks: TrackView[], t: DropTarget) => {
    const m = modelRef.current;
    const existing = new Set(t.kind === "list" ? listEntries(m, t.list!).map((e) => e.track.id) : []);
    const toAdd = tracks.length > 1 ? tracks.filter((x) => !existing.has(x.id) && existing.add(x.id)) : tracks;
    const skipped = tracks.length - toAdd.length;
    if (!toAdd.length) {
      setListMessage(`All ${tracks.length} tracks are already in that list.`);
      return;
    }
    setListMessage(skipped ? `Added ${toAdd.length} (${skipped} already in the list were skipped).` : null);
    if (t.kind === "new") {
      const id = newGroupId();
      setFocusGroup(id);
      save(addToSublist(m, { newList: id }, toAdd, 0));
    } else save(addToSublist(m, t.list!, toAdd, t.index!));
  };

  // -------------------------------------------------------------------------
  // Rows: selection, drag start, keyboard
  // -------------------------------------------------------------------------

  /** A list's rows as shown, top to bottom (rows of collapsed sections are hidden). */
  const visibleOrder = (list: ListKey): string[] => {
    const m = modelRef.current;
    if (list !== SET) return listEntries(m, list).map((e) => e.uid);
    return m.entries.filter((e) => !e.section || !findGroup(m, e.section)?.collapsed).map((e) => e.uid);
  };

  const rows: RowHandlers = {
    onRowPointerDown: (e, list, uid) =>
      begin(e, () => {
        const cur = selRef.current;
        let uids: string[];
        if (cur.list === list && cur.uids.has(uid)) uids = visibleOrder(list).filter((u) => cur.uids.has(u));
        else {
          // Dragging an unselected row drags just that row (and selects it), as in Windows.
          uids = [uid];
          setSel(selectOnly(list, uids));
        }
        const first = listEntries(modelRef.current, list).find((x) => x.uid === uids[0]);
        return { kind: "tracks", list, uids, label: uids.length === 1 ? (first?.track.name ?? "1 track") : `${uids.length} tracks` };
      }),
    onRowClick: (e, list, uid) => {
      if ((e.target as HTMLElement).closest("button, input, a")) return;
      setSel((cur) => clickSelect(cur, list, visibleOrder(list), uid, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey }));
      // Keep keyboard focus on the list so Alt+arrows, Ctrl+A and Esc work right away.
      (e.currentTarget as HTMLElement).closest<HTMLElement>("ol[tabindex]")?.focus({ preventScroll: true });
    },
    onListKeyDown: (e, list) => {
      if ((e.target as HTMLElement).closest("input, button")) return;
      const cur = selRef.current;
      if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && cur.list === list && cur.uids.size) {
        e.preventDefault();
        const uids = visibleOrder(list).filter((u) => cur.uids.has(u));
        save(keyboardMove(modelRef.current, list, uids, e.key === "ArrowUp" ? -1 : 1));
        requestAnimationFrame(() => document.getElementById(`set-row-${uids[0]}`)?.scrollIntoView({ block: "nearest" }));
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSel(selectOnly(list, visibleOrder(list)));
      } else if (e.key === "Escape") setSel(emptySelection);
    },
    onRemove: (list, uid) => {
      setSel((cur) => ({ ...cur, uids: new Set([...cur.uids].filter((u) => u !== uid)) }));
      save(removeEntry(modelRef.current, list, uid));
    },
    dragging: new Set(drag?.payload.kind === "tracks" ? drag.payload.uids : []),
  };

  const onGroupPointerDown = (e: React.PointerEvent, id: string) =>
    begin(e, () => {
      const g = findGroup(modelRef.current, id);
      if (!g) return null;
      const n = g.kind === "sublist" ? g.entries.length : modelRef.current.entries.filter((x) => x.section === id).length;
      return { kind: "group", groupId: id, label: `${g.name.trim() || "Untitled list"} · ${n} track${n === 1 ? "" : "s"}` };
    });

  // -------------------------------------------------------------------------
  // Set-level actions
  // -------------------------------------------------------------------------

  const hasSections = model.groups.some((g) => g.kind === "section");
  const doHarmonicSort = () => {
    setUndo(model);
    const sorted = harmonicSort(
      entries.map((e) => ({ ...e.track, entry: e })),
      direction,
    ).map((t) => t.entry);
    save(withEntries(model, sorted));
  };

  const push = async () => {
    if (setId == null) return;
    setPushing(true);
    setMessage(null);
    try {
      await saveChain.current;
      const d = await api<SetDetail>(`/api/sets/${setId}/push`, { body: {} });
      setDetail(d);
      setMessage("Pushed to Spotify. Open it there and switch on Mix to fine-tune the transitions.");
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setPushing(false);
    }
  };

  const pushGroup = async (id: string) => {
    if (setId == null) return;
    setPushingGroup(id);
    setListMessage(null);
    try {
      await saveChain.current; // the list's latest name and tracks must be on the server first
      const d = await api<SetDetail>(`/api/sets/${setId}/groups/${id}/push`, { body: {} });
      setDetail(d);
      const pushed = d.groups.find((g) => g.id === id);
      setModel((m) => ({
        ...m,
        groups: m.groups.map((g) => (g.id === id ? { ...g, spotifyPlaylistId: pushed?.spotifyPlaylistId ?? null } : g)),
      }));
      setListMessage(`Pushed as “${d.name} – ${pushed?.name ?? ""}”.`);
    } catch (e) {
      setListMessage((e as Error).message);
    } finally {
      setPushingGroup(null);
    }
  };

  const askDelete = (id: string) => {
    const g = findGroup(model, id);
    if (!g) return;
    if (g.entries.length === 0) save(deleteSublist(model, id, "discard"));
    else setDeleting(id);
  };

  const rename = async (name: string) => {
    if (!setId || !name.trim() || name === detail?.name) return;
    setDetail(await api<SetDetail>(`/api/sets/${setId}`, { method: "PUT", body: { name: name.trim() } }));
  };

  const removeSet = async () => {
    if (!setId || !confirm(`Delete the set "${detail?.name}"? (A playlist already pushed to Spotify is not touched.)`)) return;
    await api(`/api/sets/${setId}`, { method: "DELETE" });
    localStorage.removeItem("currentSet");
    setSetId(null);
    setSets(await api<SetSummary[]>("/api/sets"));
  };

  const player = usePlayer(); // to highlight a suggestion that's playing
  /** Where suggestions come from (ticked in the Suggested box). Remembered. */
  const [suggestFrom, setSuggestFrom] = useState<SuggestFrom>(loadSuggestFrom);
  const toggleSuggestFrom = (part: keyof SuggestFrom) =>
    setSuggestFrom((prev) => {
      const next = { ...prev, [part]: !prev[part] };
      localStorage.setItem("suggestFrom", JSON.stringify(next));
      return next;
    });

  /**
   * Tracks that could follow the selected one, best transition first, from:
   * - the library: tracks not in the set or any sublist;
   * - the sublists: tracks not (also) in the set. `fromList` says which list
   *   each came from (the first, if a track is in several).
   */
  const { suggestions, fromList } = useMemo(() => {
    const fromList = new Map<string, string>();
    if (!selectedEntry || wide) return { suggestions: [], fromList };
    const inSet = new Set(entries.map((e) => e.track.id));
    const pool: TrackView[] = [];
    if (suggestFrom.sublists) {
      for (const g of lists) {
        for (const e of g.entries) {
          if (inSet.has(e.track.id) || fromList.has(e.track.id)) continue;
          fromList.set(e.track.id, g.id);
          pool.push(e.track);
        }
      }
    }
    if (suggestFrom.library) pool.push(...library.filter((t) => !usedIds.has(t.id)));
    const withData = pool.filter((t) => t.bpm != null || t.key != null);
    return { suggestions: suggestNext(selectedEntry.track, withData, direction, 12), fromList };
  }, [selectedEntry, usedIds, library, direction, wide, entries, lists, suggestFrom]);

  /**
   * "+" on a suggestion: insert it after the selected track. One from a
   * sublist moves out of that list into the set, as dragging it there would.
   */
  const addSuggestion = (track: TrackView) => {
    const list = fromList.get(track.id);
    const m = modelRef.current;
    const e = list ? listEntries(m, list).find((x) => x.track.id === track.id) : undefined;
    if (!list || !e) return void insert({ tracks: [track], skipExisting: false });
    const at = selectedEntry ? entries.indexOf(selectedEntry) + 1 : entries.length;
    save(moveTracks(m, list, [e.uid], SET, at, selectedEntry?.section ?? null));
    // Select it, so the next suggestions follow on from it (as after any insert).
    setSel(selectOnly(SET, [e.uid]));
  };
  const listName = (id: string) => findGroup(model, id)?.name.trim() || "Untitled list";

  const setTrackIds = entries.map((e) => e.track.id);
  const suggestionIds = suggestions.map((x) => x.track.id);
  const totalMs = entries.reduce((sum, e) => sum + e.track.durationMs, 0);
  const bpms = entries.map((e) => e.track.bpm).filter((b): b is number => b != null);
  const labels = entries.map((e) => `${e.track.name} – ${artistLine(e.track)}`);
  const target = drag?.target ?? libDrop;
  const draggingGroup = drag?.payload.kind === "group" ? drag.payload.groupId : null;
  const deletingGroup = deleting ? findGroup(model, deleting) : undefined;

  // The set as blocks: single tracks, and sections (runs of tracks sharing a section).
  const blocks: ({ kind: "row"; index: number } | { kind: "section"; group: Group; start: number; end: number })[] = [];
  for (let i = 0; i < entries.length; ) {
    const s = entries[i]!.section;
    const group = s ? findGroup(model, s) : undefined;
    if (s && group) {
      const [start, end] = sectionRange(entries, s)!;
      blocks.push({ kind: "section", group, start, end });
      i = end;
    } else blocks.push({ kind: "row", index: i++ });
  }

  const rowProps = (i: number, showTransition = true) => {
    const e = entries[i]!;
    return {
      entry: e,
      index: i,
      previous: showTransition ? (entries[i - 1]?.track ?? null) : null,
      selected: sel.list === SET && sel.uids.has(e.uid),
      faded: rows.dragging.has(e.uid) || (draggingGroup != null && e.section === draggingGroup),
      setTrackIds,
      rows,
    };
  };

  /**
   * Look the set's and its sublists' tracks up on Beatport. The server skips
   * tracks already looked up (unless retrying misses) and paces the requests;
   * progress is polled like the library's lookups.
   */
  const lookUpBeatport = async (retryMisses: boolean) => {
    setMessage(null);
    try {
      const body = { trackIds: [...usedIds], retryMisses, what: "beatport" };
      setBeatportProgress(await api<LookupProgress>("/api/lookup", { body }));
      const timer = setInterval(async () => {
        const p = await api<LookupProgress>("/api/lookup/status").catch(() => null);
        if (!p) return;
        setBeatportProgress(p);
        if (p.running) return;
        clearInterval(timer);
        bump();
        if (p.error && /log in/i.test(p.error)) onBeatportLost();
      }, 1000);
    } catch (e) {
      setMessage((e as Error).message);
    }
  };

  const setColumn = (
    <div className="set-col" data-zone="set" data-scroll>
      <div className="panel-head">
        <h2>Set</h2>
        <div className="row gap">
          <select
            value={setId ?? ""}
            onChange={(e) => setSetId(e.target.value ? Number(e.target.value) : null)}
            aria-label="Current set"
          >
            <option value="">– choose a set –</option>
            {sets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.trackCount})
              </option>
            ))}
          </select>
          <button
            onClick={() => {
              const name = prompt("Name for the new set", "New set");
              if (name?.trim()) void createSet(name.trim());
            }}
          >
            + New set
          </button>
        </div>
      </div>

      {!detail ? (
        <div className="empty">
          Create a set with <strong>+ New set</strong>, or just press <strong>+</strong> on a track in the library (or drag
          tracks here).
        </div>
      ) : (
        <>
          <div className="set-meta row gap">
            <input
              key={detail.id}
              className="set-name"
              defaultValue={detail.name}
              onBlur={(e) => void rename(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
              aria-label="Set name"
            />
            <span className="muted">
              {entries.length} track{entries.length === 1 ? "" : "s"} · {formatDuration(totalMs)}
              {bpms.length > 0 && ` · ${Math.round(Math.min(...bpms))}–${Math.round(Math.max(...bpms))} BPM`}
            </span>
          </div>
          <div className="row gap wrap">
            <label>
              Energy plan
              <select value={direction} onChange={(e) => setDirection(e.target.value as EnergyDirection)}>
                <option value="any">ignore energy</option>
                <option value="up">build up</option>
                <option value="hold">hold steady</option>
                <option value="down">cool down</option>
              </select>
            </label>
            <button
              onClick={doHarmonicSort}
              disabled={entries.length < 3 || hasSections}
              title={
                hasSections
                  ? "Ungroup the sections first: harmonic sort reorders every track"
                  : "Keep the opener; order the rest for the smoothest key/tempo flow"
              }
            >
              ⇅ Harmonic sort
            </button>
            {undo && (
              <button
                onClick={() => {
                  save(undo);
                  setUndo(null);
                }}
              >
                ↶ Undo sort
              </button>
            )}
            <button className="primary" onClick={push} disabled={pushing || entries.length === 0}>
              {pushing ? "Pushing…" : detail.spotifyPlaylistId ? "⇡ Update Spotify playlist" : "⇡ Push to Spotify"}
            </button>
            {detail.spotifyPlaylistId && (
              <a href={`https://open.spotify.com/playlist/${detail.spotifyPlaylistId}`} target="_blank" rel="noreferrer">
                Open in Spotify ↗
              </a>
            )}
            {beatport && (
              <button
                onClick={() => void lookUpBeatport(false)}
                disabled={beatportProgress?.running || usedIds.size === 0}
                title="Fetch BPM, key and genre from Beatport for the tracks in this set and its sublists (each track once, one every two seconds)"
              >
                <span className="src-tag src-beatport" aria-hidden>
                  B
                </span>{" "}
                Look up on Beatport
              </button>
            )}
            <button className="danger" onClick={removeSet}>
              Delete set
            </button>
          </div>
          {message && (
            <div className="notice" role="status">
              {message}
            </div>
          )}
          {beatportProgress && <BeatportNotice p={beatportProgress} onRetry={() => void lookUpBeatport(true)} />}

          <div className="curves">
            <CurveChart title="Energy" values={entries.map((e) => e.track.energy)} labels={labels} domain={[1, 10]} />
            <CurveChart title="BPM" values={entries.map((e) => e.track.bpm)} labels={labels} domain={null} />
          </div>

          <ol
            ref={listRef}
            className="set-list"
            data-list={SET}
            data-count={entries.length}
            tabIndex={0}
            aria-label="Tracks in the set"
            onKeyDown={(e) => rows.onListKeyDown(e, SET)}
          >
            {blocks.map((b) =>
              b.kind === "row" ? (
                <SetRow key={entries[b.index]!.uid} {...rowProps(b.index)} />
              ) : (
                <SectionBlock
                  key={b.group.id}
                  group={b.group}
                  start={b.start}
                  end={b.end}
                  entries={entries}
                  setTrackIds={setTrackIds}
                  dropInto={target?.kind === "list" && target.list === SET && target.section === b.group.id}
                  faded={draggingGroup === b.group.id}
                  rowProps={rowProps}
                  onGroupPointerDown={onGroupPointerDown}
                  onRename={(name) => save(updateGroup(model, b.group.id, { name }))}
                  onToggle={() => save(updateGroup(model, b.group.id, { collapsed: !b.group.collapsed }))}
                  onUngroup={() => save(ungroup(model, b.group.id))}
                />
              ),
            )}
          </ol>
          {entries.length === 0 && (
            <div className="empty">
              Empty set: add tracks from the library with +, or drag them here (or back from a sublist).
            </div>
          )}

          {!wide && selectedEntry && (
            <div className="suggestions">
              <div className="suggestions-head">
                <h3>
                  Suggested after <em>{selectedEntry.track.name}</em>
                </h3>
                <span className="suggest-from" role="group" aria-label="Suggest tracks from">
                  from
                  <label>
                    <input type="checkbox" checked={suggestFrom.library} onChange={() => toggleSuggestFrom("library")} /> Library
                  </label>
                  <label>
                    <input type="checkbox" checked={suggestFrom.sublists} onChange={() => toggleSuggestFrom("sublists")} /> Sublists
                  </label>
                </span>
              </div>
              {suggestions.length === 0 ? (
                <div className="muted">
                  {!suggestFrom.library && !suggestFrom.sublists
                    ? "Tick Library or Sublists to get suggestions."
                    : suggestFrom.library
                      ? "Sync playlists and find BPM/key to get suggestions."
                      : "No sublist tracks with BPM or key to suggest."}
                </div>
              ) : (
                <ul>
                  {suggestions.map(({ track, transition: t }, i) => (
                    <li key={track.id} className={player.now?.trackId === track.id ? "playing" : undefined}>
                      <button
                        className="add"
                        onClick={() => addSuggestion(track)}
                        title={
                          fromList.has(track.id)
                            ? `Move it from “${listName(fromList.get(track.id)!)}” to after the selected track`
                            : "Insert after the selected track"
                        }
                      >
                        +
                      </button>
                      {/* Plays the suggestions from here, so ⏭ moves on to the next one. */}
                      <PlayButton trackIds={suggestionIds} index={i} label={track.name} />
                      <span className="sugg-title">
                        {fromList.has(track.id) && (
                          <span className="sugg-from" title={`In the sublist “${listName(fromList.get(track.id)!)}”`}>
                            {listName(fromList.get(track.id)!)}
                          </span>
                        )}
                        {track.name} <span className="muted">– {artistLine(track)}</span>
                      </span>
                      <KeyBadge code={track.key} />
                      <span className="num">{track.bpm != null ? Math.round(track.bpm) : "–"}</span>
                      <EnergyMeter value={track.energy} compact />
                      <TransitionInfo t={t} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );

  return (
    <section
      // Library hidden: set and sublists side by side. Library shown: stacked.
      // Either way the border between them can be dragged (sizes kept in localStorage).
      style={detail ? { [wide ? "gridTemplateColumns" : "gridTemplateRows"]: splitTracks(split) } : undefined}
      className={`set-panel ${wide ? "wide" : "stacked"} ${libDrop?.kind === "list" && libDrop.list === SET ? "drop-target" : ""}`}
      onDragOver={onPanelDragOver}
      onDragLeave={onPanelDragLeave}
      onDrop={onPanelDrop}
    >
      {setColumn}
      {detail && (
        <Splitter
          direction={wide ? "columns" : "rows"}
          share={split}
          defaultShare={0.5}
          minBefore={wide ? 360 : 140}
          minAfter={wide ? 300 : 120}
          label={wide ? "Resize the set and the sublists" : "Resize the set and the sublists below it"}
          onChange={onSplitChange}
        />
      )}
      {detail && (
        <Sublists
          lists={lists}
          setName={detail.name}
          sel={sel}
          rows={rows}
          newActive={target?.kind === "new"}
          draggingGroup={draggingGroup}
          pushingId={pushingGroup}
          focusGroup={focusGroup}
          message={listMessage}
          onNew={() => {
            const id = newGroupId();
            setFocusGroup(id);
            save(createSublist(model, id));
          }}
          onGroupPointerDown={onGroupPointerDown}
          onRename={(id, name) => save(updateGroup(model, id, { name }))}
          onPush={(id) => void pushGroup(id)}
          onDelete={askDelete}
          listSummaries={listSummaries}
          onRequest={(r) => void handleRequest(r)}
        />
      )}

      {/* While dragging: a badge under the pointer, and a line where the drop would land. */}
      {drag && (
        <div className="drag-badge live" style={{ left: drag.x + 14, top: drag.y + 10 }} aria-hidden>
          {drag.payload.label}
        </div>
      )}
      {target?.line && <div className="drop-line" style={target.line} aria-hidden />}

      {deletingGroup && (
        <DeleteSublistDialog
          group={deletingGroup}
          onChoose={(choice) => {
            if (choice !== "cancel") save(deleteSublist(model, deletingGroup.id, choice));
            setDeleting(null);
          }}
        />
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Hit-testing helpers
// ---------------------------------------------------------------------------

/** The insertion index for pointer height `y` in a list: before the first row whose middle is below it. */
function rowIndexAt(zone: HTMLElement, y: number): number {
  for (const row of zone.querySelectorAll<HTMLElement>("[data-row]")) {
    const r = row.getBoundingClientRect();
    if (y < r.top + r.height / 2) return Number(row.dataset.index);
  }
  return Number(zone.dataset.count ?? 0);
}

/** Where to draw the insertion line for `index` (viewport coordinates). */
function lineAt(zone: HTMLElement, index: number, section: string | null): { top: number; left: number; width: number } {
  const zr = zone.getBoundingClientRect();
  const rowsEls = [...zone.querySelectorAll<HTMLElement>("[data-row]")];
  const row = rowsEls.find((r) => Number(r.dataset.index) === index);
  if (row) {
    // Landing just before a section (not inside it): draw above the whole section box.
    const box = row.closest<HTMLElement>(".section-box");
    const target = box && !section && box.querySelector("[data-row]") === row ? box : row;
    return { top: target.getBoundingClientRect().top - 4, left: zr.left, width: zr.width };
  }
  const last = rowsEls.at(-1);
  if (last) {
    // After the last row; outside a section that ends the list, below its box.
    const box = last.closest<HTMLElement>(".section-box");
    const target = box && !section ? box : last;
    return { top: target.getBoundingClientRect().bottom + 2, left: zr.left, width: zr.width };
  }
  const empty = zone.querySelector<HTMLElement>(".sublist-empty") ?? zone;
  return { top: empty.getBoundingClientRect().top + 2, left: zr.left, width: zr.width };
}

// ---------------------------------------------------------------------------
// Rows and sections
// ---------------------------------------------------------------------------

interface SetRowProps {
  entry: Entry;
  index: number;
  /** The track before this one, to show the transition into it (null: none shown). */
  previous: TrackView | null;
  selected: boolean;
  faded: boolean;
  setTrackIds: string[];
  rows: RowHandlers;
}

function SetRow({ entry, index, previous, selected, faded, setTrackIds, rows }: SetRowProps) {
  const t = entry.track;
  const player = usePlayer();
  const playTrack = usePlayTrack();
  const playing = player.now?.trackId === t.id;
  return (
    <li
      className={["set-item", selected && "selected", faded && "being-dragged", playing && "playing"].filter(Boolean).join(" ")}
    >
      {previous && <TransitionLine previous={previous} track={t} index={index} setTrackIds={setTrackIds} />}
      <div
        className="set-track"
        id={`set-row-${entry.uid}`}
        data-row=""
        data-index={index}
        onPointerDown={(e) => rows.onRowPointerDown(e, SET, entry.uid)}
        onClick={(e) => rows.onRowClick(e, SET, entry.uid)}
        onDoubleClick={(e) => {
          // Double-click = the ▶ button (but not on the buttons themselves).
          if (!(e.target as HTMLElement).closest("button")) playTrack(setTrackIds, index);
        }}
        title="Drag to move · Shift/Ctrl+click to select several · double-click to play"
      >
        <span className="handle" aria-hidden>
          ⠿
        </span>
        <PlayButton trackIds={setTrackIds} index={index} label={t.name} />
        <span className="pos">{index + 1}</span>
        {t.imageUrl ? <img src={t.imageUrl} alt="" width={32} height={32} /> : <span className="img-ph" />}
        <span className="set-title">
          {t.name}
          <span className="muted"> – {artistLine(t)}</span>
        </span>
        <TagChips track={t} max={2} />
        <KeyBadge code={t.key} />
        <span className="num" title="BPM">
          {t.bpm != null ? t.bpm.toFixed(t.bpm % 1 ? 1 : 0) : "–"}
        </span>
        <EnergyMeter value={t.energy} compact />
        <button className="remove" onClick={() => rows.onRemove(SET, entry.uid)} aria-label={`Remove ${t.name} from set`}>
          ×
        </button>
      </div>
    </li>
  );
}

/** The verdict line between two set tracks, with "▶ Preview mix". */
function TransitionLine({
  previous,
  track,
  index,
  setTrackIds,
}: {
  previous: TrackView;
  track: TrackView;
  index: number;
  setTrackIds: string[];
}) {
  const player = usePlayer();
  return (
    <TransitionInfo t={transition(previous, track)}>
      <button
        className="link preview"
        disabled={player.phase !== "ready"}
        title={`Play the last ${PREVIEW_LEAD_MS / 1000} seconds of ${previous.name}, then into ${track.name}`}
        onClick={() =>
          // Start the previous track near its end; Spotify then continues into this one.
          void player.play(setTrackIds, index - 1, Math.max(0, previous.durationMs - PREVIEW_LEAD_MS))
        }
      >
        ▶ Preview mix
      </button>
    </TransitionInfo>
  );
}

/**
 * A section: a named block of set tracks (a sublist dragged into the set).
 * Drag it by its header to move the whole block; collapse it to save room.
 */
function SectionBlock({
  group,
  start,
  end,
  entries,
  setTrackIds,
  dropInto,
  faded,
  rowProps,
  onGroupPointerDown,
  onRename,
  onToggle,
  onUngroup,
}: {
  group: Group;
  start: number;
  end: number;
  entries: Entry[];
  setTrackIds: string[];
  /** Tracks being dragged would join this section. */
  dropInto: boolean;
  faded: boolean;
  rowProps: (i: number, showTransition?: boolean) => SetRowProps;
  onGroupPointerDown: (e: React.PointerEvent, id: string) => void;
  onRename: (name: string) => void;
  onToggle: () => void;
  onUngroup: () => void;
}) {
  const n = end - start;
  const total = entries.slice(start, end).reduce((sum, e) => sum + e.track.durationMs, 0);
  const previous = entries[start - 1]?.track;
  const first = entries[start]!.track;
  return (
    <li className={`section-item ${faded ? "being-dragged" : ""}`}>
      {previous && <TransitionLine previous={previous} track={first} index={start} setTrackIds={setTrackIds} />}
      <div
        className={`section-box ${group.collapsed ? "collapsed" : ""} ${dropInto ? "drop-into" : ""}`}
        // Expanded: tracks can be dropped into it. Collapsed: it acts as one row (drops go before or after it).
        {...(group.collapsed ? { "data-row": "", "data-index": start } : { "data-section": group.id })}
      >
        <div className="section-head" data-section-head="" onPointerDown={(e) => onGroupPointerDown(e, group.id)}>
          <span className="handle" title="Drag to move the whole section; drag it to Sublists to make it a list again">
            ⠿
          </span>
          <button
            className="collapse"
            onClick={onToggle}
            aria-expanded={!group.collapsed}
            aria-label={group.collapsed ? "Expand section" : "Collapse section"}
          >
            {group.collapsed ? "▸" : "▾"}
          </button>
          <GroupName value={group.name} placeholder="Untitled section" onSave={onRename} />
          <span className="muted small-text nowrap">
            section · {n} track{n === 1 ? "" : "s"} · {formatDuration(total)}
            {group.collapsed && ` · #${start + 1}–${end}`}
          </span>
          <button className="small" onClick={onUngroup} title="Turn the section back into plain set tracks">
            Ungroup
          </button>
        </div>
        {!group.collapsed && (
          <ol className="section-rows">
            {Array.from({ length: n }, (_, k) => (
              // The transition into the first track is drawn above the box, so skip it here.
              <SetRow key={entries[start + k]!.uid} {...rowProps(start + k, k > 0)} />
            ))}
          </ol>
        )}
      </div>
    </li>
  );
}

/** Progress, then the outcome, of a Beatport lookup. */
function BeatportNotice({ p, onRetry }: { p: LookupProgress; onRetry: () => void }) {
  if (p.running) {
    return (
      <div className="notice" role="status">
        Beatport: {p.done}/{p.total}, found {p.found}
        <progress max={p.total || 1} value={p.done} />
      </div>
    );
  }
  if (p.error) {
    return (
      <div className="notice warn" role="status">
        Beatport lookup stopped: {p.error}
      </div>
    );
  }
  return (
    <div className="notice" role="status">
      {p.total === 0
        ? "Every track here has been looked up on Beatport already."
        : `Beatport lookup finished: found ${p.found} of ${p.total} tracks.`}{" "}
      {p.found < p.total || p.total === 0 ? (
        <button className="link" onClick={onRetry}>
          Retry the ones Beatport didn't have
        </button>
      ) : null}
    </div>
  );
}

/** Which pools "Suggested after" draws from. Both by default. */
interface SuggestFrom {
  library: boolean;
  sublists: boolean;
}

function loadSuggestFrom(): SuggestFrom {
  try {
    const v = JSON.parse(localStorage.getItem("suggestFrom") ?? "{}") as Partial<SuggestFrom>;
    return { library: v.library !== false, sublists: v.sublists !== false };
  } catch {
    return { library: true, sublists: true };
  }
}
