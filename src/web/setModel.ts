import type { SetDetail, SetGroup, TrackView } from "../shared/types";

/**
 * The editable shape of a set in the browser, and every change you can make
 * to it, as pure functions (each returns a new model and leaves the old one
 * alone, which is what React wants and what makes them easy to test).
 *
 * - `entries`: the set in play order. An entry inside a section carries that
 *   section's id; a section is always one unbroken run of entries.
 * - `groups`: sublists (in screen order, each with its own entries) and
 *   sections (which own no entries themselves; the set's entries point at them).
 *
 * Moving never copies: tracks leave where they were. A section left with no
 * tracks disappears; an empty sublist stays until you delete it.
 */

export interface Entry {
  /** Stable per-row id for React and selection (a track can appear twice). */
  uid: string;
  track: TrackView;
  /** The section this set entry belongs to (always null inside a sublist). */
  section: string | null;
}

export interface Group {
  id: string;
  kind: "sublist" | "section";
  name: string;
  collapsed: boolean;
  spotifyPlaylistId: string | null;
  /** A sublist's tracks; always empty for a section. */
  entries: Entry[];
}

export interface SetModel {
  entries: Entry[];
  groups: Group[];
}

/** "set" for the main list, otherwise a sublist's id. */
export type ListKey = string;
export const SET: ListKey = "set";

let uidCounter = 0;
export const newUid = () => `e${++uidCounter}`;
export const newGroupId = () => crypto.randomUUID();

const entry = (track: TrackView, section: string | null = null): Entry => ({ uid: newUid(), track, section });

export function fromDetail(d: SetDetail): SetModel {
  return {
    entries: d.tracks.map((t, i) => entry(t, d.sectionIds[i] ?? null)),
    groups: d.groups.map((g: SetGroup) => ({
      id: g.id,
      kind: g.kind,
      name: g.name,
      collapsed: g.collapsed,
      spotifyPlaylistId: g.spotifyPlaylistId,
      entries: g.tracks.map((t) => entry(t)),
    })),
  };
}

/** The body for PUT /api/sets/:id. */
export function toSaveBody(m: SetModel) {
  return {
    trackIds: m.entries.map((e) => e.track.id),
    sectionIds: m.entries.map((e) => e.section),
    groups: m.groups.map((g) => ({
      id: g.id,
      kind: g.kind,
      name: g.name,
      collapsed: g.collapsed,
      trackIds: g.entries.map((e) => e.track.id),
    })),
  };
}

export const sublists = (m: SetModel) => m.groups.filter((g) => g.kind === "sublist");
export const findGroup = (m: SetModel, id: string) => m.groups.find((g) => g.id === id);
export const listEntries = (m: SetModel, list: ListKey): Entry[] =>
  list === SET ? m.entries : (findGroup(m, list)?.entries ?? []);

/** Where a section's run of entries starts and ends (end exclusive); null if it has none. */
export function sectionRange(entries: Entry[], sectionId: string): [number, number] | null {
  const start = entries.findIndex((e) => e.section === sectionId);
  if (start < 0) return null;
  let end = start;
  while (end < entries.length && entries[end]!.section === sectionId) end++;
  return [start, end];
}

/**
 * A whole section can't land in the middle of another one: if `index` falls
 * strictly inside a section, move it to that section's end.
 */
export function snapOutsideSections(entries: Entry[], index: number): number {
  const before = entries[index - 1]?.section;
  if (before && entries[index]?.section === before) return sectionRange(entries, before)![1];
  return index;
}

/** Put sublists back in the given order, keeping the sections. */
function withSublists(m: SetModel, lists: Group[], entries = m.entries): SetModel {
  const sections = m.groups.filter((g) => g.kind === "section" && entries.some((e) => e.section === g.id));
  return { entries, groups: [...lists, ...sections] };
}

/** Replace one sublist's entries. */
const setListEntries = (lists: Group[], id: string, entries: Entry[]) =>
  lists.map((g) => (g.id === id ? { ...g, entries } : g));

/**
 * Move tracks (by uid, all from one list) to `to` at `index`. `to` may be the
 * set, a sublist, or `{ newList: id }` to start a new unnamed list (shown
 * first). In the set, `section` says which section they join (or none).
 */
export function moveTracks(
  m: SetModel,
  from: ListKey,
  uids: string[],
  to: ListKey | { newList: string },
  index: number,
  section: string | null = null,
): SetModel {
  const wanted = new Set(uids);
  const source = listEntries(m, from);
  const moving = source.filter((e) => wanted.has(e.uid));
  if (!moving.length) return m;
  // Moving within one list: the rows taken out above the drop point shift it up.
  if (typeof to === "string" && to === from) {
    index -= source.slice(0, index).filter((e) => wanted.has(e.uid)).length;
  }
  const rest = source.filter((e) => !wanted.has(e.uid));

  let entries = m.entries;
  let lists = sublists(m);
  if (from === SET) entries = rest;
  else lists = setListEntries(lists, from, rest);

  if (typeof to !== "string") {
    const fresh: Group = {
      id: to.newList,
      kind: "sublist",
      name: "",
      collapsed: false,
      spotifyPlaylistId: null,
      entries: moving.map((e) => ({ ...e, section: null })),
    };
    lists = [fresh, ...lists];
  } else if (to === SET) {
    const placed = moving.map((e) => ({ ...e, section }));
    entries = [...entries.slice(0, index), ...placed, ...entries.slice(index)];
  } else {
    const target = lists.find((g) => g.id === to)!;
    const placed = moving.map((e) => ({ ...e, section: null }));
    lists = setListEntries(lists, to, [...target.entries.slice(0, index), ...placed, ...target.entries.slice(index)]);
  }
  return withSublists(m, lists, entries);
}

/**
 * Move a whole group. Into the set (at `index`, snapped outside other
 * sections) a sublist becomes a section and a section moves as one block;
 * into the sublists (at `position` among them) a section becomes a sublist
 * again and a sublist changes place.
 */
export function moveGroup(
  m: SetModel,
  groupId: string,
  to: { list: "set"; index: number } | { list: "sublists"; position: number },
): SetModel {
  const group = findGroup(m, groupId);
  if (!group) return m;
  let entries = m.entries;
  let lists = sublists(m);
  let block: Entry[];

  // Take the group out of where it is now.
  if (group.kind === "section") {
    const range = sectionRange(entries, groupId);
    if (!range) return m;
    block = entries.slice(range[0], range[1]);
    entries = [...entries.slice(0, range[0]), ...entries.slice(range[1])];
    if (to.list === "set") {
      // Dropping inside or right next to itself changes nothing.
      if (to.index >= range[0] && to.index <= range[1]) return m;
      if (to.index > range[1]) to = { list: "set", index: to.index - block.length };
    }
  } else {
    block = group.entries;
    const pos = lists.findIndex((g) => g.id === groupId);
    lists = lists.filter((g) => g.id !== groupId);
    if (to.list === "sublists" && to.position > pos) to = { list: "sublists", position: to.position - 1 };
  }

  if (to.list === "set") {
    const at = snapOutsideSections(entries, Math.min(to.index, entries.length));
    const placed = block.map((e) => ({ ...e, section: groupId }));
    entries = [...entries.slice(0, at), ...placed, ...entries.slice(at)];
    return withSections(entries, lists, m, { ...group, kind: "section", entries: [] });
  }
  const asList: Group = { ...group, kind: "sublist", collapsed: false, entries: block.map((e) => ({ ...e, section: null })) };
  const at = Math.min(Math.max(0, to.position), lists.length);
  lists = [...lists.slice(0, at), asList, ...lists.slice(at)];
  return withSublists({ ...m, groups: m.groups.filter((g) => g.id !== groupId) }, lists, entries);
}

/** Sections still in use after a change, plus `added` (a group that just became a section). */
function withSections(entries: Entry[], lists: Group[], m: SetModel, added: Group): SetModel {
  const others = m.groups.filter((g) => g.kind === "section" && g.id !== added.id && entries.some((e) => e.section === g.id));
  return { entries, groups: [...lists, ...others, added] };
}

/** Insert library tracks into the set at `index`, in `section` (or none). */
export function insertTracks(m: SetModel, tracks: TrackView[], index: number, section: string | null): SetModel {
  const added = tracks.map((t) => entry(t, section));
  return { ...m, entries: [...m.entries.slice(0, index), ...added, ...m.entries.slice(index)] };
}

/**
 * Add library tracks to a sublist at `index`, or start a new unnamed list
 * with them (`{ newList: id }`, shown first). For the set, use insertTracks.
 */
export function addToSublist(m: SetModel, to: ListKey | { newList: string }, tracks: TrackView[], index: number): SetModel {
  const added = tracks.map((t) => entry(t));
  if (typeof to !== "string") {
    const fresh: Group = { id: to.newList, kind: "sublist", name: "", collapsed: false, spotifyPlaylistId: null, entries: added };
    return withSublists(m, [fresh, ...sublists(m)]);
  }
  const target = findGroup(m, to);
  if (!target || target.kind !== "sublist") return m;
  const entries = [...target.entries.slice(0, index), ...added, ...target.entries.slice(index)];
  return withSublists(m, setListEntries(sublists(m), to, entries));
}

/** Remove one row from the set or a sublist. */
export function removeEntry(m: SetModel, list: ListKey, uid: string): SetModel {
  if (list === SET) return withSublists(m, sublists(m), m.entries.filter((e) => e.uid !== uid));
  return withSublists(m, setListEntries(sublists(m), list, listEntries(m, list).filter((e) => e.uid !== uid)));
}

/** Take every copy of a track out of the set or a sublist (an emptied section goes too). */
export function removeTrackFrom(m: SetModel, list: ListKey, trackId: string): SetModel {
  const keep = (e: Entry) => e.track.id !== trackId;
  if (list === SET) return withSublists(m, sublists(m), m.entries.filter(keep));
  return withSublists(m, setListEntries(sublists(m), list, listEntries(m, list).filter(keep)));
}

/** Dissolve a section: its tracks stay where they are, as plain set tracks. */
export function ungroup(m: SetModel, sectionId: string): SetModel {
  const entries = m.entries.map((e) => (e.section === sectionId ? { ...e, section: null } : e));
  return withSublists(m, sublists(m), entries);
}

/** Delete a sublist; its tracks go back to the end of the set, or away with it. */
export function deleteSublist(m: SetModel, id: string, tracks: "back" | "discard"): SetModel {
  const list = findGroup(m, id);
  if (!list) return m;
  const lists = sublists(m).filter((g) => g.id !== id);
  const entries = tracks === "back" ? [...m.entries, ...list.entries.map((e) => ({ ...e, section: null }))] : m.entries;
  return withSublists(m, lists, entries);
}

export function createSublist(m: SetModel, id: string): SetModel {
  const fresh: Group = { id, kind: "sublist", name: "", collapsed: false, spotifyPlaylistId: null, entries: [] };
  return withSublists(m, [fresh, ...sublists(m)]);
}

/** Change a group's name or collapsed state. */
export function updateGroup(m: SetModel, id: string, patch: Partial<Pick<Group, "name" | "collapsed">>): SetModel {
  return { ...m, groups: m.groups.map((g) => (g.id === id ? { ...g, ...patch } : g)) };
}

/** Replace the set's track order (e.g. after harmonic sort), keeping groups. */
export function withEntries(m: SetModel, entries: Entry[]): SetModel {
  return withSublists(m, sublists(m), entries);
}

/**
 * Keyboard reordering (Alt+↑/↓): move the selected rows one step. In the set,
 * stepping past a section's edge leaves it, and stepping in from inside keeps
 * it; tracks moving between two tracks of one section join that section.
 */
export function keyboardMove(m: SetModel, list: ListKey, uids: string[], delta: -1 | 1): SetModel {
  const entries = listEntries(m, list);
  const picked = new Set(uids);
  const idx = entries.flatMap((e, i) => (picked.has(e.uid) ? [i] : []));
  if (!idx.length) return m;
  const first = idx[0]!;
  const last = idx.at(-1)!;
  if ((delta < 0 && first === 0) || (delta > 0 && last === entries.length - 1)) return m;
  const index = delta < 0 ? first - 1 : last + 2; // in the list's current coordinates
  if (list !== SET) return moveTracks(m, list, uids, list, index);

  const rest = entries.filter((e) => !picked.has(e.uid));
  const at = index - idx.filter((i) => i < index).length;
  const before = rest[at - 1]?.section ?? null;
  const after = rest[at]?.section ?? null;
  const own = entries[first]!.section;
  const allSame = idx.every((i) => entries[i]!.section === own);
  const section = before && before === after ? before : own && allSame && (before === own || after === own) ? own : null;
  return moveTracks(m, list, uids, list, index, section);
}

/**
 * After reloading a set from the server, give rows the uids they had before
 * (matching tracks in order within each list), so the selection survives.
 */
export function reuseUids(prev: SetModel, next: SetModel): SetModel {
  const carry = (old: Entry[], fresh: Entry[]): Entry[] => {
    const pool = [...old];
    return fresh.map((e) => {
      const i = pool.findIndex((p) => p.track.id === e.track.id);
      return i >= 0 ? { ...e, uid: pool.splice(i, 1)[0]!.uid } : e;
    });
  };
  return {
    entries: carry(prev.entries, next.entries),
    groups: next.groups.map((g) => ({ ...g, entries: carry(findGroup(prev, g.id)?.entries ?? [], g.entries) })),
  };
}
