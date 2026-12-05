import type { SetDetail, SetGroup, SetSummary } from "../shared/types";
import { db, getTrackViews, tx } from "./db";
import { pushPlaylist } from "./spotify";

/**
 * DJ sets: ordered track lists you build in the app. They live in the local
 * database (so you can draft freely) until you press "Push to Spotify", which
 * writes the set as a private playlist in your account, ready to open in
 * Spotify's Mix mode.
 *
 * A set can also have groups (see the set_groups table): sublists beside the
 * set, each pushable as its own playlist, and sections inside the set.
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

/** An error the HTTP layer reports with this status (instead of 500). */
const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

interface GroupRow {
  id: string;
  kind: "sublist" | "section";
  name: string;
  collapsed: number;
  spotify_playlist_id: string | null;
}

export function getSet(id: number): SetDetail | null {
  const row = db.prepare("SELECT * FROM sets WHERE id = ?").get(id) as SetRow | undefined;
  if (!row) return null;
  const entries = db
    .prepare("SELECT track_id, section_id FROM set_tracks WHERE set_id = ? ORDER BY position")
    .all(id) as { track_id: string; section_id: string | null }[];
  const groupRows = db
    .prepare("SELECT * FROM set_groups WHERE set_id = ? ORDER BY position")
    .all(id) as unknown as GroupRow[];
  const groupTracks = db.prepare("SELECT track_id FROM group_tracks WHERE group_id = ? ORDER BY position");
  const groups: SetGroup[] = groupRows.map((g) => ({
    id: g.id,
    kind: g.kind,
    name: g.name,
    collapsed: Boolean(g.collapsed),
    spotifyPlaylistId: g.spotify_playlist_id,
    tracks: g.kind === "sublist" ? getTrackViews((groupTracks.all(g.id) as { track_id: string }[]).map((r) => r.track_id)) : [],
  }));
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    spotifyPlaylistId: row.spotify_playlist_id,
    pushedAt: row.pushed_at,
    updatedAt: row.updated_at,
    tracks: getTrackViews(entries.map((e) => e.track_id)),
    sectionIds: entries.map((e) => e.section_id),
    groups,
  };
}

/** What the browser sends to save groups: everything but Spotify state, which the server keeps. */
export interface GroupInput {
  id: string;
  kind: "sublist" | "section";
  name: string;
  collapsed: boolean;
  /** A sublist's tracks (ignored for sections). */
  trackIds: string[];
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

/**
 * Save name/description/order/groups. `trackIds` is the full new order
 * (duplicates allowed, e.g. for a reprise) and `sectionIds` the section of
 * each entry. `groups`, when given, replaces all of the set's groups; Spotify
 * playlist links of groups that still exist are kept.
 */
export function updateSet(
  id: number,
  patch: { name?: string; description?: string; trackIds?: string[]; sectionIds?: (string | null)[]; groups?: GroupInput[] },
): SetDetail | null {
  if (!db.prepare("SELECT 1 FROM sets WHERE id = ?").get(id)) return null;
  tx(() => {
    if (patch.name !== undefined) db.prepare("UPDATE sets SET name = ? WHERE id = ?").run(patch.name, id);
    if (patch.description !== undefined) db.prepare("UPDATE sets SET description = ? WHERE id = ?").run(patch.description, id);
    if (patch.groups) writeGroups(id, patch.groups);
    if (patch.trackIds) {
      // A section reference must name one of this set's sections; anything else becomes "no section".
      const sections = new Set(
        (db.prepare("SELECT id FROM set_groups WHERE set_id = ? AND kind = 'section'").all(id) as { id: string }[]).map((r) => r.id),
      );
      writeTracks(
        id,
        patch.trackIds,
        patch.trackIds.map((_, i) => {
          const s = patch.sectionIds?.[i] ?? null;
          return s && sections.has(s) ? s : null;
        }),
      );
    }
    db.prepare("UPDATE sets SET updated_at = datetime('now') WHERE id = ?").run(id);
  });
  return getSet(id);
}

function writeTracks(setId: number, trackIds: string[], sectionIds: (string | null)[] = []) {
  db.prepare("DELETE FROM set_tracks WHERE set_id = ?").run(setId);
  const ins = db.prepare("INSERT INTO set_tracks (set_id, position, track_id, section_id) VALUES (?, ?, ?, ?)");
  trackIds.forEach((t, i) => ins.run(setId, i, t, sectionIds[i] ?? null));
}

function writeGroups(setId: number, groups: GroupInput[]) {
  // Remember which Spotify playlist each group was pushed to, then rewrite.
  const pushed = new Map(
    (
      db.prepare("SELECT id, spotify_playlist_id, pushed_at FROM set_groups WHERE set_id = ?").all(setId) as {
        id: string;
        spotify_playlist_id: string | null;
        pushed_at: string | null;
      }[]
    ).map((r) => [r.id, r]),
  );
  db.prepare("DELETE FROM set_groups WHERE set_id = ?").run(setId); // group_tracks go with them (cascade)
  const insGroup = db.prepare(
    `INSERT INTO set_groups (id, set_id, kind, name, position, collapsed, spotify_playlist_id, pushed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insTrack = db.prepare("INSERT INTO group_tracks (group_id, position, track_id) VALUES (?, ?, ?)");
  groups.forEach((g, i) => {
    const prev = pushed.get(g.id);
    insGroup.run(g.id, setId, g.kind, g.name, i, g.collapsed ? 1 : 0, prev?.spotify_playlist_id ?? null, prev?.pushed_at ?? null);
    if (g.kind === "sublist") g.trackIds.forEach((t, j) => insTrack.run(g.id, j, t));
  });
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
    mirrorPlaylist(playlistId, set.name, set.tracks.map((t) => t.id));
  });
  return getSet(id)!;
}

/**
 * Push one sublist as its own playlist, named "<set name> – <list name>".
 * Pushing again updates that playlist (as for sets).
 */
export async function pushGroup(setId: number, groupId: string): Promise<SetDetail> {
  const set = getSet(setId);
  if (!set) throw httpError(404, "Set not found");
  const group = set.groups.find((g) => g.id === groupId);
  if (!group || group.kind !== "sublist") throw httpError(404, "Sublist not found");
  if (!group.name.trim()) throw httpError(400, "Name the list before pushing it.");
  if (!group.tracks.length) throw httpError(400, "The list is empty.");
  const name = `${set.name} – ${group.name.trim()}`;
  const playlistId = await pushPlaylist({
    existingId: group.spotifyPlaylistId,
    name,
    description: `A sublist of the set "${set.name}". Built with Setline`,
    uris: group.tracks.map((t) => t.uri),
  });
  tx(() => {
    db.prepare("UPDATE set_groups SET spotify_playlist_id = ?, pushed_at = datetime('now') WHERE id = ?").run(playlistId, groupId);
    mirrorPlaylist(playlistId, name, group.tracks.map((t) => t.id));
  });
  return getSet(setId)!;
}

/** Keep the local playlist list in step so a pushed playlist appears there without a refresh. */
function mirrorPlaylist(playlistId: string, name: string, trackIds: string[]) {
  db.prepare(
    `INSERT INTO playlists (id, name, track_count, readable, sort_order, synced_at) VALUES (?, ?, ?, 1, -0.5, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, track_count = excluded.track_count, synced_at = excluded.synced_at`,
  ).run(playlistId, name, trackIds.length);
  db.prepare("DELETE FROM playlist_tracks WHERE playlist_id = ?").run(playlistId);
  const ins = db.prepare("INSERT INTO playlist_tracks (playlist_id, position, track_id) VALUES (?, ?, ?)");
  trackIds.forEach((t, i) => ins.run(playlistId, i, t));
}
