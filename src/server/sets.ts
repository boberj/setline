import type { SetDetail, SetSummary } from "../shared/types";
import { db, getTrackViews, tx } from "./db";
import { pushPlaylist } from "./spotify";

/**
 * DJ sets: ordered track lists you build in the app. They live in the local
 * database (so you can draft freely) until you press "Push to Spotify", which
 * writes the set as a private playlist in your account, ready to open in
 * Spotify's Mix mode.
 */

interface SetRow {
  id: number;
  name: string;
  description: string;
  spotify_playlist_id: string | null;
  pushed_at: string | null;
  updated_at: string;
}

export function listSets(): SetSummary[] {
  const rows = db
    .prepare(
      `SELECT s.*, (SELECT COUNT(*) FROM set_tracks st WHERE st.set_id = s.id) AS track_count
       FROM sets s ORDER BY s.updated_at DESC`,
    )
    .all() as unknown as (SetRow & { track_count: number })[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    trackCount: r.track_count,
    spotifyPlaylistId: r.spotify_playlist_id,
    updatedAt: r.updated_at,
  }));
}

export function getSet(id: number): SetDetail | null {
  const row = db.prepare("SELECT * FROM sets WHERE id = ?").get(id) as SetRow | undefined;
  if (!row) return null;
  const ids = (
    db.prepare("SELECT track_id FROM set_tracks WHERE set_id = ? ORDER BY position").all(id) as { track_id: string }[]
  ).map((r) => r.track_id);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    spotifyPlaylistId: row.spotify_playlist_id,
    pushedAt: row.pushed_at,
    updatedAt: row.updated_at,
    tracks: getTrackViews(ids),
  };
}

export function createSet(name: string, trackIds: string[] = []): SetDetail {
  const id = tx(() => {
    const res = db.prepare("INSERT INTO sets (name) VALUES (?)").run(name);
    const setId = Number(res.lastInsertRowid);
    writeTracks(setId, trackIds);
    return setId;
  });
  return getSet(id)!;
}

/** Save name/description/order. `trackIds` is the full new order (duplicates allowed, e.g. for a reprise). */
export function updateSet(id: number, patch: { name?: string; description?: string; trackIds?: string[] }): SetDetail | null {
  tx(() => {
    if (patch.name !== undefined) db.prepare("UPDATE sets SET name = ? WHERE id = ?").run(patch.name, id);
    if (patch.description !== undefined) db.prepare("UPDATE sets SET description = ? WHERE id = ?").run(patch.description, id);
    if (patch.trackIds) writeTracks(id, patch.trackIds);
    db.prepare("UPDATE sets SET updated_at = datetime('now') WHERE id = ?").run(id);
  });
  return getSet(id);
}

function writeTracks(setId: number, trackIds: string[]) {
  db.prepare("DELETE FROM set_tracks WHERE set_id = ?").run(setId);
  const ins = db.prepare("INSERT INTO set_tracks (set_id, position, track_id) VALUES (?, ?, ?)");
  trackIds.forEach((t, i) => ins.run(setId, i, t));
}

export function deleteSet(id: number): void {
  db.prepare("DELETE FROM sets WHERE id = ?").run(id);
}

/** Push the set to Spotify and mirror the result in the local playlist cache. */
export async function pushSet(id: number): Promise<SetDetail> {
  const set = getSet(id);
  if (!set) throw new Error("Set not found");
  if (!set.tracks.length) throw new Error("The set is empty.");
  const playlistId = await pushPlaylist({
    existingId: set.spotifyPlaylistId,
    name: set.name,
    // Spotify rejects line breaks in descriptions.
    description: (set.description || "Built with Setline").replace(/\s*\n\s*/g, " "),
    uris: set.tracks.map((t) => t.uri),
  });
  tx(() => {
    db.prepare("UPDATE sets SET spotify_playlist_id = ?, pushed_at = datetime('now') WHERE id = ?").run(playlistId, id);
    // Keep the local playlist list in step so the set appears there without a refresh.
    db.prepare(
      `INSERT INTO playlists (id, name, track_count, readable, sort_order, synced_at) VALUES (?, ?, ?, 1, -0.5, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, track_count = excluded.track_count, synced_at = excluded.synced_at`,
    ).run(playlistId, set.name, set.tracks.length);
    db.prepare("DELETE FROM playlist_tracks WHERE playlist_id = ?").run(playlistId);
    const ins = db.prepare("INSERT INTO playlist_tracks (playlist_id, position, track_id) VALUES (?, ?, ?)");
    set.tracks.forEach((t, i) => ins.run(playlistId, i, t.id));
  });
  return getSet(id)!;
}
