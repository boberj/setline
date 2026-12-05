import type { TagMatch } from "../shared/types";
import { discogsAuthorization } from "./config";
import { normalizeTitle } from "./text";

/**
 * Genre/style tags from Discogs (https://www.discogs.com/developers).
 *
 * Discogs files every release under broad genres ("Electronic") and, more
 * usefully for DJs, specific styles ("Deep House", "Tech House", "Breaks").
 * Spotify has no per-track genre, and its per-artist genres are being phased
 * out, so this is the best free source for electronic music.
 *
 * Matching: Discogs knows releases (records, EPs, albums), not Spotify tracks,
 * so we search for a release containing a track with this title by this
 * artist and take that release's styles. Since styles describe the whole
 * release, an artist's own release is preferred over a "Various Artists"
 * compilation, whose styles cover every track on it.
 *
 * Needs credentials: an application's consumer key and secret (DISCOGS_KEY and
 * DISCOGS_SECRET), or a personal access token (DISCOGS_TOKEN). They're sent in
 * a header rather than the URL, so they don't end up in logs. Discogs allows
 * 60 requests a minute with either; we pace requests at a bit over one a second.
 */

const API = "https://api.discogs.com";
/** Discogs asks every client to identify itself; nothing personal goes in here. */
const USER_AGENT = "Setline/1.0";
const MAX_TAGS = 6;
const PACE_MS = 1100;

/** The parts of a /database/search result we use. */
export interface DiscogsResult {
  id: number;
  type?: string;
  /** "Artist - Release title" */
  title: string;
  year?: string | number;
  format?: string[];
  genre?: string[];
  style?: string[];
  uri?: string;
}

export interface TrackForTags {
  name: string;
  artists: string[];
  album: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let nextRequestAt = 0;

async function discogsGet(path: string, params: Record<string, string>): Promise<{ results?: DiscogsResult[] }> {
  const url = `${API}${path}?${new URLSearchParams(params)}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const wait = nextRequestAt - Date.now();
    if (wait > 0) await sleep(wait);
    nextRequestAt = Date.now() + PACE_MS;
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Authorization: discogsAuthorization() ?? "", Accept: "application/json" },
    });
    if (res.status === 401 || res.status === 403) throw new Error("Discogs rejected the credentials (check DISCOGS_KEY and DISCOGS_SECRET, or DISCOGS_TOKEN, in .env).");
    if (res.status === 429) {
      // Over the per-minute limit: Discogs counts a moving 60-second window.
      nextRequestAt = Date.now() + 15_000 * (attempt + 1);
      continue;
    }
    if (!res.ok) throw new Error(`Discogs request failed (${res.status})`);
    // Close to the limit (e.g. other apps on the same token): slow down.
    if (Number(res.headers.get("x-discogs-ratelimit-remaining") ?? 60) < 3) nextRequestAt = Date.now() + 10_000;
    return (await res.json()) as { results?: DiscogsResult[] };
  }
  throw new Error("Discogs kept saying 'too many requests'. Try again in a minute.");
}

/** Look up tags for one track; null when Discogs has nothing that matches. */
export async function discogsTags(track: TrackForTags): Promise<{ tags: string[]; match: TagMatch } | null> {
  const artist = track.artists[0] ?? "";
  const title = normalizeTitle(track.name);
  if (!artist || !title) return null;
  // First a precise search (artist field + track field), then a looser free-text one.
  const precise = await discogsGet("/database/search", { type: "release", artist, track: title, per_page: "25" });
  let pick = pickRelease(precise.results ?? [], track, true);
  if (!pick) {
    // A free-text hit on a "Various Artists" release says nothing about this
    // track's artist, so only the artist's own releases count here.
    const loose = await discogsGet("/database/search", { type: "release", q: `${artist} ${title}`, per_page: "25" });
    pick = pickRelease(loose.results ?? [], track, false);
  }
  return pick;
}

const isCompilation = (r: DiscogsResult) =>
  (r.format ?? []).some((f) => /compilation/i.test(f)) || /^various\b/i.test(r.title);

/**
 * From search results, pick the release whose styles best describe this track
 * and return its tags. Exported for tests.
 *
 * - The release's artist must be one of the track's artists, or "Various"
 *   when `allowVarious` (the search itself already filtered on the artist).
 * - Prefer, in order: the artist's own release over a compilation; one with
 *   styles; one titled like the track or its Spotify album; the earliest.
 * - Tags are the styles, or the broad genres if a release has no styles.
 */
export function pickRelease(
  results: DiscogsResult[],
  track: TrackForTags,
  allowVarious = true,
): { tags: string[]; match: TagMatch } | null {
  const wanted = track.artists.map(normalizeTitle).filter(Boolean);
  const titles = new Set([normalizeTitle(track.name), normalizeTitle(track.album)].filter(Boolean));
  const candidates = results
    .filter((r) => (r.type ?? "release") === "release" && (r.style?.length || r.genre?.length))
    .map((r) => {
      const [artistPart = "", ...rest] = r.title.split(" - ");
      const releaseArtist = normalizeTitle(artistPart);
      const releaseTitle = normalizeTitle(rest.join(" - "));
      const byArtist = wanted.some((w) => releaseArtist.includes(w) || (releaseArtist && w.includes(releaseArtist)));
      const compilation = isCompilation(r);
      const year = Number(r.year) || null;
      const score = (compilation ? 0 : 4) + (r.style?.length ? 2 : 0) + (titles.has(releaseTitle) ? 1 : 0);
      return { r, ok: byArtist || (allowVarious && compilation), score, year };
    })
    .filter((c) => c.ok);
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score || (a.year ?? 9999) - (b.year ?? 9999));
  const best = candidates[0]!.r;
  const tags = (best.style?.length ? best.style : (best.genre ?? [])).slice(0, MAX_TAGS);
  return {
    tags,
    match: {
      title: best.title,
      year: Number(best.year) || null,
      url: best.uri ? `https://www.discogs.com${best.uri}` : `https://www.discogs.com/release/${best.id}`,
    },
  };
}
