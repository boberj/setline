import { parseKey } from "../shared/music";
import type { TagMatch } from "../shared/types";
import { normalizeTitle } from "./text";

/**
 * Matching Beatport catalogue tracks to Spotify tracks, and reading their
 * BPM, key and genre. Kept apart from beatport.ts (the login and requests)
 * so it can be tested without a database or network.
 */

/** The parts of a Beatport v4 catalogue track we use. */
export interface BeatportTrack {
  id: number;
  name: string;
  /** "Original Mix", "Extended Mix", "Radio Edit", "Some Artist Remix"… */
  mix_name?: string | null;
  slug?: string;
  artists?: { name: string }[];
  remixers?: { name: string }[];
  isrc?: string | null;
  length_ms?: number | null;
  bpm?: number | null;
  key?: { name?: string; camelot_number?: number; camelot_letter?: string } | null;
  genre?: { name: string } | null;
  sub_genre?: { name: string } | null;
  publish_date?: string | null;
  new_release_date?: string | null;
}

export interface TrackForBeatport {
  name: string;
  artists: string[];
  durationMs: number;
  isrc: string | null;
}

export interface BeatportHit {
  bpm: number | null;
  key: string | null;
  /** Genre, then sub-genre when it has one. */
  tags: string[];
  match: TagMatch;
}

/** "Afterglow - Extended Mix" / "Afterglow (Extended Mix)" → "extended mix"; "" when there's none. */
export function spotifyMixName(name: string): string {
  const m = / - (.+)$/.exec(name) ?? /\(([^)]*(?:mix|edit|remix|dub|version|rework)[^)]*)\)\s*$/i.exec(name);
  return (m?.[1] ?? "").toLowerCase().trim();
}

/**
 * From Beatport results, pick the one that is this track. Exported for tests.
 *
 * - `byIsrc`: the results came from an ISRC lookup, so they are the same
 *   recording; any of them will do (the same track on a compilation, say).
 * - Otherwise a result must share an artist and the title (ignoring the mix
 *   name), and the version is chosen by: length within 3 seconds of Spotify's,
 *   then the same mix name ("Extended Mix" vs "Radio Edit": they differ in
 *   length, and a remix can differ in BPM and key), then the earliest release.
 *   Without a matching length or mix name, a different version is too much of
 *   a guess, so nothing is picked.
 */
export function pickBeatportTrack(results: BeatportTrack[], track: TrackForBeatport, byIsrc: boolean): BeatportHit | null {
  const wanted = track.artists.map(normalizeTitle).filter(Boolean);
  const title = normalizeTitle(track.name);
  const mix = spotifyMixName(track.name);
  const candidates = results
    .filter((r) => r.bpm || r.key?.name)
    .map((r) => {
      const artists = [...(r.artists ?? []), ...(r.remixers ?? [])].map((a) => normalizeTitle(a.name));
      const sameArtist = artists.some((a) => wanted.some((w) => a === w || a.includes(w) || w.includes(a)));
      const sameTitle = normalizeTitle(r.name) === title;
      const lengthClose = r.length_ms != null && track.durationMs > 0 && Math.abs(r.length_ms - track.durationMs) <= 3000;
      const rMix = (r.mix_name ?? "").toLowerCase().trim();
      // Spotify often leaves "Original Mix" off the title.
      const sameMix = rMix === mix || (!mix && rMix === "original mix");
      const score = (lengthClose ? 2 : 0) + (sameMix ? 1 : 0);
      const date = r.publish_date ?? r.new_release_date ?? "9999";
      return { r, ok: byIsrc || (sameArtist && sameTitle && score > 0), score, date };
    })
    .filter((c) => c.ok);
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score || a.date.localeCompare(b.date));
  const best = candidates[0]!.r;
  const tags = [best.genre?.name, best.sub_genre?.name].filter((t): t is string => Boolean(t?.trim()));
  const artists = (best.artists ?? []).map((a) => a.name).join(", ");
  const year = Number((best.publish_date ?? best.new_release_date ?? "").slice(0, 4)) || null;
  return {
    bpm: best.bpm ? Math.round(best.bpm * 10) / 10 : null,
    key: beatportKey(best.key),
    tags: [...new Set(tags)],
    match: {
      title: `${artists ? `${artists} - ` : ""}${best.name}${best.mix_name ? ` (${best.mix_name})` : ""}`,
      year,
      url: `https://www.beatport.com/track/${best.slug || "track"}/${best.id}`,
    },
  };
}

/** Beatport keys come as a Camelot number and letter, and as a name ("A Minor", "Eb Major"). */
export function beatportKey(key: BeatportTrack["key"]): string | null {
  if (!key) return null;
  if (key.camelot_number && key.camelot_letter) {
    const code = parseKey(`${key.camelot_number}${key.camelot_letter}`);
    if (code) return code;
  }
  return parseKey(key.name ?? null);
}
