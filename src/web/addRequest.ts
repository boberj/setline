import type { TrackView } from "../shared/types";

/**
 * Requests from the library to the set panel, which owns the set and its
 * sublists. (The two are siblings; App passes requests from one to the other.)
 */

/** "+ New sublist" as a destination: sublist ids are UUIDs, so this can't clash. */
export const NEW_SUBLIST = "new";

/**
 * Add tracks to the current set, or to one of its sublists.
 * - `to`: "set" (the default), a sublist's id, or NEW_SUBLIST.
 * - `skipExisting`: leave out tracks already used (used for bulk adds, so
 *   adding a playlist twice doesn't double everything). A single add still
 *   allows a repeat, e.g. for a reprise.
 * - `setName`: name for a new set, if no set exists yet (e.g. the playlist's name).
 * - `position`: where to insert in the set (from a drop); default: after the selected set track.
 */
export interface AddRequest {
  tracks: TrackView[];
  skipExisting: boolean;
  to?: string;
  setName?: string;
  /** Insert at this index in the set (from a drop); default: after the selected set track. */
  position?: number;
}

/** Take a track out of the set ("set") or a sublist (its id): every copy of it there. */
export interface RemoveRequest {
  remove: string;
  from: string;
}

export type ListRequest = AddRequest | RemoveRequest;
export const isRemove = (r: ListRequest): r is RemoveRequest => "remove" in r;

/** What the library's "add to" menu needs to know about the set and its sublists. */
export interface ListSummary {
  /** "set" or a sublist's id. */
  key: string;
  name: string;
  trackIds: Set<string>;
}
