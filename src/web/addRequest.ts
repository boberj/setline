import type { TrackView } from "../shared/types";

/**
 * A request from the library to add tracks to the current set.
 * - `skipExisting`: leave out tracks already in the set (used for bulk adds,
 *   so adding a playlist twice doesn't double everything). A single "+" add
 *   still allows a repeat, e.g. for a reprise.
 * - `setName`: name for a new set, if no set exists yet (e.g. the playlist's name).
 * - `position`: where to insert, when tracks were dropped at a specific spot.
 */
export interface AddRequest {
  tracks: TrackView[];
  skipExisting: boolean;
  setName?: string;
  /** Insert at this index in the set (from a drop); default: after the selected set track. */
  position?: number;
}
