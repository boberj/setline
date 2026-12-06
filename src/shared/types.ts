/**
 * Shapes of the JSON exchanged between the browser and the local server.
 * Keeping them in one shared file means a change on one side is a type error
 * on the other, instead of a silent runtime bug.
 */

/**
 * Where a BPM / key / energy value came from. The order of this array is the
 * **priority order** used to decide which value is shown when several sources
 * disagree. You chose: Mix-mode screenshot first (Spotify's own analysis),
 * then your manual edits, then the automatic lookups. ReccoBeats beats
 * GetSongBPM because it matches on the exact Spotify track ID, while GetSongBPM
 * matches on artist + title text and can pick the wrong version.
 *
 * Beatport (only when you've logged in to it) sits above both automatic
 * lookups: its BPM and key come with the exact release you'd buy, and for
 * electronic music they are what DJ stores and most DJs' libraries show.
 */
export const SOURCE_PRIORITY = ["screenshot", "manual", "beatport", "reccobeats", "getsongbpm"] as const;
export type AttrSource = (typeof SOURCE_PRIORITY)[number];

export interface SourceValues {
  bpm: number | null;
  key: string | null;
  energy: number | null;
}

export interface TrackView {
  id: string;
  uri: string;
  name: string;
  artists: string[];
  album: string;
  durationMs: number;
  imageUrl: string | null;
  isrc: string | null;
  /** Effective values after applying SOURCE_PRIORITY. */
  bpm: number | null;
  key: string | null;
  energy: number | null;
  /** Which source each effective value came from. */
  bpmSource: AttrSource | null;
  keySource: AttrSource | null;
  energySource: AttrSource | null;
  /** Every source's raw values, so the UI can show disagreements. */
  bySource: Partial<Record<AttrSource, SourceValues>>;
  /** True when sources disagree on key, or on BPM by more than 2%. */
  conflict: boolean;
  /**
   * Genre/style tags shown for the track: Discogs styles you haven't deleted,
   * then the tags you added yourself. A name appears once even if both have it.
   */
  tags: TagView[];
  /** Discogs tags you deleted. Kept so a new lookup doesn't bring them back; they can be restored. */
  hiddenTags: string[];
  /** The Discogs release the tags came from, so a wrong match is easy to spot. */
  tagMatch: TagMatch | null;
  /** The Beatport track matched to this one (its page, to check the match or buy it). */
  beatportMatch: TagMatch | null;
}

/** Where a tag came from: you, a Discogs release's styles, or Beatport's genre and sub-genre. */
export type TagSource = "manual" | "discogs" | "beatport";

export interface TagView {
  name: string;
  source: TagSource;
}

export interface TagMatch {
  title: string;
  year: number | null;
  url: string;
}

export interface PlaylistView {
  id: string;
  name: string;
  ownerName: string;
  imageUrl: string | null;
  trackCount: number;
  /** False when Spotify only returns metadata (playlists you don't own). */
  readable: boolean;
  /** Number of tracks we have stored locally; null if never synced. */
  syncedCount: number | null;
  syncedAt: string | null;
  /** How many synced tracks have both BPM and key. */
  analyzedCount: number;
}

export interface StatusView {
  loggedIn: boolean;
  user: { id: string; name: string } | null;
  spotifyConfigured: boolean;
  redirectUri: string;
  getSongBpmConfigured: boolean;
  /** Are Discogs credentials set (needed for the genre/style tag lookup)? */
  discogsConfigured: boolean;
  claudeConfigured: boolean;
  /** Local Ollama reader: is the server running, and is the configured model pulled? */
  ollama: { reachable: boolean; model: string; installed: boolean };
  /** Does the current Spotify login include the playback scopes? (If not: log in again.) */
  playbackScopes: boolean;
  /** The optional Beatport login: null when you're not logged in to Beatport. */
  beatport: { username: string } | null;
}

/** Which vision model reads Mix-mode screenshots. */
export type ScreenshotReader = "claude" | "ollama";

export interface SetSummary {
  id: number;
  name: string;
  trackCount: number;
  spotifyPlaylistId: string | null;
  updatedAt: string;
}

export interface SetDetail {
  id: number;
  name: string;
  description: string;
  spotifyPlaylistId: string | null;
  pushedAt: string | null;
  updatedAt: string;
  /** The set in play order, sections included. */
  tracks: TrackView[];
  /** For each entry of `tracks`: the section it belongs to, or null. */
  sectionIds: (string | null)[];
  /** Sublists (in screen order) and sections. */
  groups: SetGroup[];
}

/**
 * A group of tracks belonging to a set: a sublist beside the set, or a
 * section inside it (whose tracks are in SetDetail.tracks, marked by sectionIds).
 */
export interface SetGroup {
  id: string;
  kind: "sublist" | "section";
  name: string;
  collapsed: boolean;
  spotifyPlaylistId: string | null;
  /** A sublist's tracks; always empty for a section. */
  tracks: TrackView[];
}

/** One row read from a Mix-mode screenshot, matched (or not) to a track. */
export interface ScreenshotRow {
  title: string;
  artist: string;
  bpm: number | null;
  /** Key exactly as printed in the screenshot. */
  keyRaw: string | null;
  /** Normalised Camelot code, or null if keyRaw couldn't be parsed. */
  key: string | null;
  /** Spotify track ID this row was matched to, if any. */
  trackId: string | null;
  /** How the match was made, for display. */
  matchNote: string;
}

export interface LookupProgress {
  running: boolean;
  total: number;
  done: number;
  found: number;
  phase: string;
  error: string | null;
}
