import { camelotFromPitchClass, parseKey } from "../shared/music";
import type { LookupProgress } from "../shared/types";
import { config, discogsAuthorization } from "./config";
import { beatportLookup, beatportUser } from "./beatport";
import { db, getTrackViews, setExternalTags, setTrackAttrs, trackIdsInSets } from "./db";
import { discogsTags } from "./discogs";
import { normalizeTitle } from "./text";

/**
 * Automatic BPM / key / energy lookup from free third-party services.
 * Spotify itself stopped providing this data to new apps in November 2024.
 *
 * 1. **ReccoBeats** (https://reccobeats.com): no API key. Accepts up to 40
 *    Spotify track IDs per request and returns tempo, key (pitch class 0–11),
 *    mode (1 = major, 0 = minor) and energy (0–1), the same encoding Spotify's
 *    retired audio-features endpoint used. Exact-ID matching makes it reliable,
 *    but its catalog doesn't cover every track.
 * 2. **GetSongBPM** (https://getsongbpm.com/api): needs a free API key and
 *    matches by artist + title text. Used only for tracks still missing BPM or
 *    key after step 1. Their terms ask for a visible link back to getsongbpm.com
 *    (the app's footer has one).
 *
 * Genre/style tags come from Discogs, in a separate lookup ("Find tags"),
 * because Discogs is slower: about one track a second (see discogs.ts).
 *
 * Beatport (BPM, key, genre), when you've logged in to it, is a third lookup,
 * started from the set panel. It only ever covers tracks in your sets and
 * sublists, and goes slowly on purpose (see beatport.ts).
 *
 * Only one lookup runs at a time; the UI polls `progress` to show a bar.
 */

const RECCOBEATS = "https://api.reccobeats.com/v1";
const GETSONGBPM = "https://api.getsong.co";

let progress: LookupProgress = { running: false, total: 0, done: 0, found: 0, phase: "idle", error: null };
export const lookupProgress = () => progress;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type LookupKind = "attrs" | "tags" | "beatport";

/** Start a lookup for the given tracks in the background: BPM/key/energy, Discogs tags, or Beatport. */
export function startLookup(trackIds: string[], retryMisses: boolean, what: LookupKind = "attrs"): void {
  if (progress.running) throw new Error("A lookup is already running.");
  if (what === "tags" && !discogsAuthorization())
    throw new Error("Add DISCOGS_KEY and DISCOGS_SECRET (or DISCOGS_TOKEN) to .env to look up tags (see the README).");
  if (what === "beatport" && !beatportUser()) throw new Error("Log in to Beatport first.");
  progress = { running: true, total: trackIds.length, done: 0, found: 0, phase: "Starting", error: null };
  const run = what === "tags" ? runTagLookup : what === "beatport" ? runBeatportLookup : runLookup;
  run(trackIds, retryMisses)
    .catch((err: unknown) => {
      progress.error = err instanceof Error ? err.message : String(err);
    })
    .finally(() => {
      progress.running = false;
      progress.phase = progress.error ? "Failed" : "Finished";
    });
}

function hasRow(trackId: string, source: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM track_attrs WHERE track_id = ? AND source = ?").get(trackId, source));
}

function isMiss(trackId: string, source: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM lookup_misses WHERE track_id = ? AND source = ?").get(trackId, source));
}

function recordMiss(trackId: string, source: string): void {
  db.prepare(
    "INSERT INTO lookup_misses (track_id, source) VALUES (?, ?) ON CONFLICT DO UPDATE SET checked_at = datetime('now')",
  ).run(trackId, source);
}

async function runLookup(trackIds: string[], retryMisses: boolean): Promise<void> {
  // --- Phase 1: ReccoBeats -------------------------------------------------
  const forRecco = trackIds.filter((id) => !hasRow(id, "reccobeats") && (retryMisses || !isMiss(id, "reccobeats")));
  progress.phase = "ReccoBeats";
  progress.total = forRecco.length;
  progress.done = 0;
  for (let i = 0; i < forRecco.length; i += 40) {
    const batch = forRecco.slice(i, i + 40);
    const found = await reccoBeatsBatch(batch);
    for (const id of batch) {
      const hit = found.get(id);
      if (hit) {
        setTrackAttrs(id, "reccobeats", hit);
        progress.found++;
      } else {
        recordMiss(id, "reccobeats");
      }
    }
    progress.done += batch.length;
    await sleep(300); // be polite to a free service
  }

  // --- Phase 2: GetSongBPM for whatever is still missing BPM or key ----------
  if (!config.getSongBpmApiKey) return;
  const stillMissing = getTrackViews(trackIds).filter(
    (t) =>
      (t.bpm == null || t.key == null) &&
      !hasRow(t.id, "getsongbpm") &&
      (retryMisses || !isMiss(t.id, "getsongbpm")),
  );
  progress.phase = "GetSongBPM";
  progress.total = stillMissing.length;
  progress.done = 0;
  for (const t of stillMissing) {
    const hit = await getSongBpmLookup(t.name, t.artists);
    if (hit) {
      setTrackAttrs(t.id, "getsongbpm", hit);
      progress.found++;
    } else {
      recordMiss(t.id, "getsongbpm");
    }
    progress.done++;
    await sleep(400); // text search is heavier on their side; stay well under their rate limit
  }
}

/** Discogs styles for tracks that haven't been looked up yet (or missed, when retrying). */
async function runTagLookup(trackIds: string[], retryMisses: boolean): Promise<void> {
  const looked = (id: string) => Boolean(db.prepare("SELECT 1 FROM tag_matches WHERE track_id = ? AND source = 'discogs'").get(id));
  const todo = getTrackViews(trackIds).filter((t) => !looked(t.id) && (retryMisses || !isMiss(t.id, "discogs")));
  progress.phase = "Discogs";
  progress.total = todo.length;
  progress.done = 0;
  for (const t of todo) {
    const hit = await discogsTags(t); // paces itself
    if (hit) {
      setExternalTags(t.id, "discogs", hit.tags, hit.match);
      progress.found++;
    } else {
      recordMiss(t.id, "discogs");
    }
    progress.done++;
  }
}

/**
 * Beatport BPM, key and genre for tracks in your sets and sublists that
 * haven't been looked up yet (or missed, when retrying). Any other track ID
 * is dropped here, whatever the caller asked for, so Beatport is never asked
 * about a whole library.
 */
async function runBeatportLookup(trackIds: string[], retryMisses: boolean): Promise<void> {
  const inSets = trackIdsInSets();
  const looked = (id: string) => Boolean(db.prepare("SELECT 1 FROM tag_matches WHERE track_id = ? AND source = 'beatport'").get(id));
  const todo = getTrackViews(trackIds.filter((id) => inSets.has(id))).filter(
    (t) => !looked(t.id) && (retryMisses || !isMiss(t.id, "beatport")),
  );
  progress.phase = "Beatport";
  progress.total = todo.length;
  progress.done = 0;
  for (const t of todo) {
    const hit = await beatportLookup(t); // paces itself
    if (hit) {
      setTrackAttrs(t.id, "beatport", { bpm: hit.bpm, key: hit.key, energy: null });
      setExternalTags(t.id, "beatport", hit.tags, hit.match);
      progress.found++;
    } else {
      recordMiss(t.id, "beatport");
    }
    progress.done++;
  }
}

// ---------------------------------------------------------------------------
// ReccoBeats
// ---------------------------------------------------------------------------

interface ReccoFeatures {
  href: string; // "https://open.spotify.com/track/<spotify id>"
  tempo: number | null;
  key: number | null;
  mode: number | null;
  energy: number | null;
}

async function reccoBeatsBatch(spotifyIds: string[]) {
  const url = `${RECCOBEATS}/audio-features?ids=${spotifyIds.join(",")}`;
  let res: Response | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    res = await fetch(url, { headers: { Accept: "application/json" } });
    if (res.status !== 429) break;
    await sleep(Number(res.headers.get("retry-after") ?? 2 ** attempt * 2) * 1000);
  }
  if (!res || !res.ok) throw new Error(`ReccoBeats request failed (${res?.status ?? "no response"})`);
  const json = (await res.json()) as { content?: ReccoFeatures[] };

  // ReccoBeats uses its own IDs; the Spotify ID is the last part of `href`.
  const out = new Map<string, { bpm: number | null; key: string | null; energy: number | null }>();
  for (const f of json.content ?? []) {
    const spotifyId = f.href?.split("/").pop();
    if (!spotifyId) continue;
    out.set(spotifyId, {
      bpm: f.tempo ? Math.round(f.tempo * 10) / 10 : null,
      key: f.key != null && f.mode != null ? camelotFromPitchClass(f.key, f.mode) : null,
      // Rescale 0–1 → 1–10 to match the energy scale DJs use (and Mixed In Key popularised).
      energy: f.energy != null ? Math.min(10, Math.max(1, Math.round(f.energy * 10))) : null,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// GetSongBPM
// ---------------------------------------------------------------------------

interface GsbSong {
  id: string;
  title: string;
  tempo?: string | number | null;
  key_of?: string | null;
  open_key?: string | null;
  artist?: { name?: string };
}

async function gsbGet(path: string, params: Record<string, string>): Promise<unknown> {
  const qs = new URLSearchParams({ api_key: config.getSongBpmApiKey, ...params });
  const res = await fetch(`${GETSONGBPM}${path}?${qs}`, { headers: { Accept: "application/json" } });
  if (res.status === 401 || res.status === 403) throw new Error("GetSongBPM rejected the API key (check GETSONGBPM_API_KEY).");
  if (!res.ok) return null;
  return res.json();
}

/** Search by title + artist and return the first result whose artist matches one of the track's artists. */
async function getSongBpmLookup(title: string, artists: string[]) {
  const cleanTitle = normalizeTitle(title);
  const mainArtist = artists[0] ?? "";
  const json = (await gsbGet("/search/", { type: "both", lookup: `song:${cleanTitle} artist:${mainArtist}` })) as {
    search?: GsbSong[] | { error: string };
  } | null;
  const results = Array.isArray(json?.search) ? json.search : [];
  const wantedArtists = artists.map((a) => normalizeTitle(a));
  const match = results.find((s) => {
    const a = normalizeTitle(s.artist?.name ?? "");
    return wantedArtists.some((w) => a.includes(w) || w.includes(a)) && normalizeTitle(s.title) === cleanTitle;
  });
  if (!match) return null;

  // Search results usually include tempo/key; if not, fetch the song details.
  let song: GsbSong = match;
  if (song.tempo == null && song.key_of == null) {
    const detail = (await gsbGet("/song/", { id: match.id })) as { song?: GsbSong } | null;
    if (detail?.song) song = detail.song;
  }
  const bpm = Number(song.tempo);
  const key = parseKey(song.key_of) ?? parseKey(song.open_key);
  if (!bpm && !key) return null;
  return { bpm: bpm || null, key, energy: null };
}
