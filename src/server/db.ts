import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config";
import { SOURCE_PRIORITY, type AttrSource, type SourceValues, type TagMatch, type TagView, type TrackView } from "../shared/types";

/**
 * Local storage uses SQLite through Node's built-in `node:sqlite` module, so
 * there is no native package to compile. The database is a single file at
 * `data/dj.sqlite`; delete it to start over (you'll lose manual edits and sets).
 */
fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, "dj.sqlite"));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  -- Small key/value store: Spotify tokens, the logged-in user, PKCE login state.
  CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  -- One row per Spotify track we've seen (from any playlist, search or set).
  CREATE TABLE IF NOT EXISTS tracks (
    id TEXT PRIMARY KEY,
    uri TEXT NOT NULL,
    name TEXT NOT NULL,
    artists TEXT NOT NULL,          -- JSON array of artist names
    album TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    image_url TEXT,
    isrc TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- BPM/key/energy, stored separately per source so that nothing is ever
  -- overwritten: the effective value is picked at read time by priority.
  CREATE TABLE IF NOT EXISTS track_attrs (
    track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    source TEXT NOT NULL,           -- screenshot | manual | beatport | reccobeats | getsongbpm
    bpm REAL,
    key TEXT,                       -- Camelot code, e.g. "8A"
    energy REAL,                    -- 1..10
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (track_id, source)
  );

  -- Remember lookups that found nothing, so we don't ask the same API again
  -- on every run (they are retried when you tick "retry misses").
  CREATE TABLE IF NOT EXISTS lookup_misses (
    track_id TEXT NOT NULL,
    source TEXT NOT NULL,
    checked_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (track_id, source)
  );

  -- Genre/style tags. source is 'manual' (yours), 'discogs' or 'beatport'.
  -- Deleting a looked-up tag only hides it, so the next lookup doesn't bring it back.
  -- Names compare case-insensitively ("deep house" = "Deep House").
  CREATE TABLE IF NOT EXISTS track_tags (
    track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    tag TEXT NOT NULL COLLATE NOCASE,
    hidden INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (track_id, source, tag)
  );

  -- Which release an automatic tag lookup matched, shown in the tag editor.
  CREATE TABLE IF NOT EXISTS tag_matches (
    track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    title TEXT NOT NULL,
    year INTEGER,
    url TEXT NOT NULL,
    checked_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (track_id, source)
  );

  CREATE TABLE IF NOT EXISTS playlists (
    id TEXT PRIMARY KEY,            -- Spotify playlist ID, or 'liked' for Liked Songs
    name TEXT NOT NULL,
    owner_id TEXT NOT NULL DEFAULT '',
    owner_name TEXT NOT NULL DEFAULT '',
    image_url TEXT,
    track_count INTEGER NOT NULL DEFAULT 0,
    snapshot_id TEXT,
    readable INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    synced_at TEXT
  );

  CREATE TABLE IF NOT EXISTS playlist_tracks (
    playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    track_id TEXT NOT NULL REFERENCES tracks(id),
    PRIMARY KEY (playlist_id, position)
  );

  -- DJ sets you build in the app. A set can be pushed to Spotify as a playlist.
  CREATE TABLE IF NOT EXISTS sets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    spotify_playlist_id TEXT,
    pushed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS set_tracks (
    set_id INTEGER NOT NULL REFERENCES sets(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    track_id TEXT NOT NULL REFERENCES tracks(id),
    PRIMARY KEY (set_id, position)
  );

  -- Groups of tracks belonging to a set. A group is either
  --   'sublist': a list beside the set (its tracks are in group_tracks), or
  --   'section': a named block inside the set (its tracks stay in set_tracks,
  --              marked with set_tracks.section_id, so the set is still one
  --              flat, playable, pushable order).
  -- Dragging a sublist into the set turns it into a section and back.
  CREATE TABLE IF NOT EXISTS set_groups (
    id TEXT PRIMARY KEY,              -- made by the browser (a random UUID)
    set_id INTEGER NOT NULL REFERENCES sets(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('sublist', 'section')),
    name TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL,        -- order of the sublists on screen
    collapsed INTEGER NOT NULL DEFAULT 0,
    spotify_playlist_id TEXT,         -- set once a sublist is pushed
    pushed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS group_tracks (
    group_id TEXT NOT NULL REFERENCES set_groups(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    track_id TEXT NOT NULL REFERENCES tracks(id),
    PRIMARY KEY (group_id, position)
  );
`);

// Databases created before sections existed lack set_tracks.section_id.
const setTrackColumns = db.prepare("PRAGMA table_info(set_tracks)").all() as { name: string }[];
if (!setTrackColumns.some((c) => c.name === "section_id")) {
  db.exec("ALTER TABLE set_tracks ADD COLUMN section_id TEXT");
}

/** Run `fn` inside a transaction: either every write lands, or none do. */
export function tx<T>(fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Key/value helpers
// ---------------------------------------------------------------------------

export function kvGet<T>(key: string): T | null {
  const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : null;
}

export function kvSet(key: string, value: unknown): void {
  db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    JSON.stringify(value),
  );
}

export function kvDelete(key: string): void {
  db.prepare("DELETE FROM kv WHERE key = ?").run(key);
}

// ---------------------------------------------------------------------------
// Tracks
// ---------------------------------------------------------------------------

export interface TrackRecord {
  id: string;
  uri: string;
  name: string;
  artists: string[];
  album: string;
  durationMs: number;
  imageUrl: string | null;
  isrc: string | null;
}

const upsertTrackStmt = db.prepare(`
  INSERT INTO tracks (id, uri, name, artists, album, duration_ms, image_url, isrc, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  ON CONFLICT(id) DO UPDATE SET
    uri = excluded.uri, name = excluded.name, artists = excluded.artists, album = excluded.album,
    duration_ms = excluded.duration_ms, image_url = excluded.image_url,
    isrc = COALESCE(excluded.isrc, tracks.isrc), updated_at = excluded.updated_at
`);

export function upsertTrack(t: TrackRecord): void {
  upsertTrackStmt.run(t.id, t.uri, t.name, JSON.stringify(t.artists), t.album, t.durationMs, t.imageUrl, t.isrc);
}

/**
 * Save (or clear) one source's values for a track. Passing all-null values
 * deletes the row, which is how "clear my manual override" works.
 */
export function setTrackAttrs(trackId: string, source: AttrSource, values: SourceValues): void {
  if (values.bpm == null && values.key == null && values.energy == null) {
    db.prepare("DELETE FROM track_attrs WHERE track_id = ? AND source = ?").run(trackId, source);
    return;
  }
  db.prepare(
    `INSERT INTO track_attrs (track_id, source, bpm, key, energy, updated_at) VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(track_id, source) DO UPDATE SET bpm = excluded.bpm, key = excluded.key,
       energy = excluded.energy, updated_at = excluded.updated_at`,
  ).run(trackId, source, values.bpm, values.key, values.energy);
  db.prepare("DELETE FROM lookup_misses WHERE track_id = ? AND source = ?").run(trackId, source);
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

/** Tidy a tag typed by hand: trim and squeeze spaces. Empty means "not a tag". */
export const cleanTag = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 40);

/** Tag sources filled by an automatic lookup (as opposed to 'manual', yours). */
export type ExternalTagSource = "discogs" | "beatport";

/**
 * Store what an automatic lookup (Discogs or Beatport) found. Tags from an
 * earlier lookup by the same source that the new one doesn't have go away
 * (deleted ones too, so "Restore" never brings back a tag the source no
 * longer gives); tags you deleted that it still has stay deleted.
 */
export function setExternalTags(trackId: string, source: ExternalTagSource, tags: string[], match: TagMatch): void {
  tx(() => {
    const keep = new Set(tags.map((t) => t.toLowerCase()));
    const old = db.prepare("SELECT tag FROM track_tags WHERE track_id = ? AND source = ?").all(trackId, source) as {
      tag: string;
    }[];
    for (const { tag } of old) {
      if (!keep.has(tag.toLowerCase())) {
        db.prepare("DELETE FROM track_tags WHERE track_id = ? AND source = ? AND tag = ?").run(trackId, source, tag);
      }
    }
    for (const tag of tags) {
      db.prepare("INSERT INTO track_tags (track_id, source, tag) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(trackId, source, tag);
    }
    db.prepare(
      `INSERT INTO tag_matches (track_id, source, title, year, url) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET title = excluded.title, year = excluded.year, url = excluded.url, checked_at = datetime('now')`,
    ).run(trackId, source, match.title, match.year, match.url);
    db.prepare("DELETE FROM lookup_misses WHERE track_id = ? AND source = ?").run(trackId, source);
  });
}

/**
 * Remove everything one source ever stored: its BPM/key values, tags, matches
 * and remembered misses. Used when you switch Beatport off and want its data gone.
 */
export function deleteSourceData(source: "beatport"): void {
  tx(() => {
    for (const table of ["track_attrs", "track_tags", "tag_matches", "lookup_misses"]) {
      db.prepare(`DELETE FROM ${table} WHERE source = ?`).run(source);
    }
  });
}

/** Every track in any set or sublist: the only tracks Beatport is asked about. */
export function trackIdsInSets(): Set<string> {
  const rows = db
    .prepare("SELECT track_id FROM set_tracks UNION SELECT track_id FROM group_tracks")
    .all() as { track_id: string }[];
  return new Set(rows.map((r) => r.track_id));
}

/**
 * Edit a track's tags: `add` your own; `remove` takes a tag off whatever its
 * source (yours are deleted, Discogs and Beatport ones hidden); `restore`
 * un-hides the looked-up tags you deleted.
 */
export function editTags(trackId: string, edit: { add: string[]; remove: string[]; restore: boolean }): void {
  tx(() => {
    for (const raw of edit.remove) {
      const tag = cleanTag(raw);
      db.prepare("DELETE FROM track_tags WHERE track_id = ? AND source = 'manual' AND tag = ?").run(trackId, tag);
      db.prepare("UPDATE track_tags SET hidden = 1 WHERE track_id = ? AND source <> 'manual' AND tag = ?").run(trackId, tag);
    }
    if (edit.restore) db.prepare("UPDATE track_tags SET hidden = 0 WHERE track_id = ?").run(trackId);
    for (const raw of edit.add) {
      const tag = cleanTag(raw);
      if (tag) db.prepare("INSERT INTO track_tags (track_id, source, tag) VALUES (?, 'manual', ?) ON CONFLICT DO NOTHING").run(trackId, tag);
    }
  });
}

interface TagRow {
  track_id: string;
  source: string;
  tag: string;
  hidden: number;
}

/**
 * Visible tags (looked-up ones first, then yours, each name once) and the
 * deleted looked-up ones. Discogs and Beatport often agree ("Tech House"):
 * the first one stored keeps the chip.
 */
function buildTags(rows: TagRow[]): { tags: TagView[]; hiddenTags: string[] } {
  const manual = rows.filter((r) => r.source === "manual");
  const mine = new Set(manual.map((r) => r.tag.toLowerCase()));
  const seen = new Set<string>();
  const once = (name: string) => !seen.has(name.toLowerCase()) && Boolean(seen.add(name.toLowerCase()));
  const external = rows.filter((r) => r.source !== "manual" && !mine.has(r.tag.toLowerCase()));
  const shown = external.filter((r) => !r.hidden && once(r.tag));
  return {
    tags: [
      ...shown.map((r) => ({ name: r.tag, source: r.source as TagView["source"] })),
      ...manual.map((r) => ({ name: r.tag, source: "manual" as const })),
    ],
    // A tag hidden for one source but still shown for the other isn't "deleted".
    hiddenTags: [...new Set(external.filter((r) => r.hidden && !seen.has(r.tag.toLowerCase())).map((r) => r.tag))],
  };
}

interface TrackRow {
  id: string;
  uri: string;
  name: string;
  artists: string;
  album: string;
  duration_ms: number;
  image_url: string | null;
  isrc: string | null;
}

interface AttrRow {
  track_id: string;
  source: AttrSource;
  bpm: number | null;
  key: string | null;
  energy: number | null;
}

/**
 * Pick the effective value of one field: the first source in SOURCE_PRIORITY
 * that has a value wins.
 */
function pick<K extends keyof SourceValues>(
  bySource: Partial<Record<AttrSource, SourceValues>>,
  field: K,
): { value: SourceValues[K]; source: AttrSource | null } {
  for (const source of SOURCE_PRIORITY) {
    const v = bySource[source]?.[field];
    if (v != null) return { value: v, source };
  }
  return { value: null as SourceValues[K], source: null };
}

/** Do the sources disagree enough that the DJ should take a look? */
function hasConflict(bySource: Partial<Record<AttrSource, SourceValues>>): boolean {
  const vals = Object.values(bySource);
  const keys = new Set(vals.map((v) => v.key).filter(Boolean));
  if (keys.size > 1) return true;
  const bpms = vals.map((v) => v.bpm).filter((b): b is number => b != null);
  return bpms.some((a) => bpms.some((b) => Math.abs(a - b) / a > 0.02));
}

/**
 * Build the TrackView objects the UI uses, preserving the order of `ids`.
 * Unknown IDs are skipped. Works in chunks to stay under SQLite's limit on the
 * number of `?` parameters in one statement.
 */
export function getTrackViews(ids: string[]): TrackView[] {
  const unique = [...new Set(ids)];
  const rows = new Map<string, TrackRow>();
  const attrs = new Map<string, AttrRow[]>();
  const tagRows = new Map<string, TagRow[]>();
  const matches = new Map<string, TagMatch>();
  const beatportMatches = new Map<string, TagMatch>();
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500);
    const marks = chunk.map(() => "?").join(",");
    for (const r of db.prepare(`SELECT * FROM tracks WHERE id IN (${marks})`).all(...chunk) as unknown as TrackRow[]) {
      rows.set(r.id, r);
    }
    for (const a of db
      .prepare(`SELECT track_id, source, bpm, key, energy FROM track_attrs WHERE track_id IN (${marks})`)
      .all(...chunk) as unknown as AttrRow[]) {
      const list = attrs.get(a.track_id) ?? [];
      list.push(a);
      attrs.set(a.track_id, list);
    }
    for (const t of db
      .prepare(`SELECT track_id, source, tag, hidden FROM track_tags WHERE track_id IN (${marks}) ORDER BY rowid`)
      .all(...chunk) as unknown as TagRow[]) {
      const list = tagRows.get(t.track_id) ?? [];
      list.push(t);
      tagRows.set(t.track_id, list);
    }
    for (const m of db
      .prepare(`SELECT track_id, source, title, year, url FROM tag_matches WHERE track_id IN (${marks})`)
      .all(...chunk) as unknown as (TagMatch & { track_id: string; source: string })[]) {
      (m.source === "beatport" ? beatportMatches : matches).set(m.track_id, { title: m.title, year: m.year, url: m.url });
    }
  }

  const views: TrackView[] = [];
  for (const id of ids) {
    const r = rows.get(id);
    if (!r) continue;
    const bySource: Partial<Record<AttrSource, SourceValues>> = {};
    for (const a of attrs.get(id) ?? []) bySource[a.source] = { bpm: a.bpm, key: a.key, energy: a.energy };
    const bpm = pick(bySource, "bpm");
    const key = pick(bySource, "key");
    const energy = pick(bySource, "energy");
    views.push({
      id: r.id,
      uri: r.uri,
      name: r.name,
      artists: JSON.parse(r.artists) as string[],
      album: r.album,
      durationMs: r.duration_ms,
      imageUrl: r.image_url,
      isrc: r.isrc,
      bpm: bpm.value,
      key: key.value,
      energy: energy.value,
      bpmSource: bpm.source,
      keySource: key.source,
      energySource: energy.source,
      bySource,
      conflict: hasConflict(bySource),
      ...buildTags(tagRows.get(id) ?? []),
      tagMatch: matches.get(id) ?? null,
      beatportMatch: beatportMatches.get(id) ?? null,
    });
  }
  return views;
}

/** Track IDs of a playlist in playlist order. */
export function playlistTrackIds(playlistId: string): string[] {
  return (
    db.prepare("SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position").all(playlistId) as {
      track_id: string;
    }[]
  ).map((r) => r.track_id);
}

/** Every track in any synced playlist, most recently synced playlists first. */
export function libraryTrackIds(): string[] {
  return (
    db
      .prepare(
        `SELECT pt.track_id FROM playlist_tracks pt JOIN playlists p ON p.id = pt.playlist_id
         GROUP BY pt.track_id ORDER BY MIN(p.sort_order), MIN(pt.position)`,
      )
      .all() as { track_id: string }[]
  ).map((r) => r.track_id);
}
