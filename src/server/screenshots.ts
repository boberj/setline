import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { parseKey } from "../shared/music";
import type { ScreenshotRow } from "../shared/types";
import type { TrackView } from "../shared/types";
import { normalizeTitle, similarity } from "./text";

/**
 * Read BPM and key from screenshots of Spotify's Mix mode.
 *
 * Spotify shows tempo and key for each track while you edit transitions in a
 * mixed playlist, but doesn't offer that data through its API. So you take
 * screenshots, and Claude (Anthropic's model, via its vision support) reads
 * them. To make matching reliable, we also send the list of tracks in the
 * playlist you screenshotted, and Claude says which listed track each row
 * belongs to. We then double-check that match locally by comparing titles.
 *
 * Nothing is saved here: the extracted rows go back to the browser for you to
 * review, and only the rows you confirm are stored (see /api/screenshots/apply).
 *
 * Authentication: `new Anthropic()` finds credentials by itself, from
 * ANTHROPIC_API_KEY in `.env`, or from a one-time `ant auth login`.
 */

const MODEL = "claude-opus-5-5";

export interface ScreenshotImage {
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  /** Base64 without the "data:...;base64," prefix. */
  data: string;
}

// The JSON shape we ask Claude to return. Structured outputs guarantee the
// response matches this schema (nullable fields are expressed with anyOf).
const nullable = (type: "number" | "string" | "integer") => ({ anyOf: [{ type }, { type: "null" }] });
const OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["rows"],
  properties: {
    rows: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "artist", "bpm", "key", "candidate_index"],
        properties: {
          title: { type: "string" },
          artist: { type: "string" },
          bpm: nullable("number"),
          key: nullable("string"),
          candidate_index: nullable("integer"),
        },
      },
    },
  },
} as const;

// Validated again on our side with zod, as a belt-and-braces check.
const OutputSchema = z.object({
  rows: z.array(
    z.object({
      title: z.string(),
      artist: z.string(),
      bpm: z.number().nullable(),
      key: z.string().nullable(),
      candidate_index: z.number().int().nullable(),
    }),
  ),
});

const SYSTEM_PROMPT = `You read screenshots of the Spotify app taken by a DJ, usually from Spotify's "Mix" mode, where each track in a mixed playlist is shown with its tempo (BPM) and musical key.

Extract one row for every track whose BPM and/or key is visible:
- title and artist exactly as shown (artist may be empty if not visible).
- bpm as a number exactly as displayed; null if not visible. Never estimate.
- key copied exactly as displayed (e.g. "8A", "A minor", "F♯m", "C"); null if not visible.
- candidate_index: the number of the matching track in the candidate list the user provides, or null if no candidate clearly matches. Match on title and artist; ignore suffixes such as "Radio Edit" or "Original Mix" only when the rest clearly matches.

Screenshots may overlap (the DJ scrolled between them): list each track only once. If a screenshot shows no BPM or key at all, return no rows for it.`;

export async function extractFromScreenshots(images: ScreenshotImage[], candidates: TrackView[]): Promise<ScreenshotRow[]> {
  const client = new Anthropic();
  const candidateList = candidates
    .map((t, i) => `${i}: ${t.name} — ${t.artists.join(", ")}`)
    .join("\n");

  const response = await client.beta.messages
    .create({
    model: MODEL,
    max_tokens: 16000,
    // If a safety classifier ever declines (unlikely for screenshots of a music
    // app), let the API retry automatically on a suitable fallback model.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    // Reading values off a screenshot is a simple task; medium effort is plenty.
    output_config: { effort: "medium", format: { type: "json_schema", schema: OUTPUT_SCHEMA } },
    system: SYSTEM_PROMPT,
    messages: [
      {
        role: "user",
        content: [
          ...images.map((img) => ({
            type: "image" as const,
            source: { type: "base64" as const, media_type: img.mediaType, data: img.data },
          })),
          {
            type: "text",
            text: candidates.length
              ? `Candidate tracks (the playlist these screenshots are from):\n${candidateList}`
              : "No candidate list is available; set candidate_index to null for every row.",
          },
        ],
      },
    ],
    })
    .catch((err: unknown) => {
      // Translate the most likely setup problems into instructions.
      if (err instanceof Anthropic.AuthenticationError) {
        throw new Error("Anthropic rejected the API key. Check ANTHROPIC_API_KEY in .env, then restart the server.");
      }
      if (err instanceof Anthropic.RateLimitError) {
        throw new Error("Anthropic rate limit reached; wait a minute and try again.");
      }
      if (err instanceof Anthropic.APIError) throw err;
      if (err instanceof Error && /authentication method/i.test(err.message)) {
        throw new Error("No Anthropic credentials found. Add ANTHROPIC_API_KEY to .env (or run `ant auth login`), then restart the server.");
      }
      throw err;
    });

  if (response.stop_reason === "refusal") {
    throw new Error("Claude declined to read these screenshots. Try cropping them to just the track list.");
  }
  if (response.stop_reason === "max_tokens") {
    throw new Error("Too many tracks in one batch; upload fewer screenshots at a time.");
  }
  const text = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  const parsed = OutputSchema.parse(JSON.parse(text));

  // Turn Claude's rows into ScreenshotRows: normalise the key and verify the match.
  const rows: ScreenshotRow[] = [];
  const seen = new Set<string>();
  for (const r of parsed.rows) {
    let track: TrackView | undefined = r.candidate_index != null ? candidates[r.candidate_index] : undefined;
    let matchNote = "Matched by Claude";
    // Sanity-check Claude's pick: the titles should look alike.
    if (track && similarity(track.name, r.title) < 0.5 && normalizeTitle(track.name) !== normalizeTitle(r.title)) {
      track = undefined;
    }
    if (!track) {
      // Fall back to our own title (+ artist) comparison over the candidates.
      const scored = candidates
        .map((c) => ({
          c,
          s: similarity(c.name, r.title) + (r.artist ? 0.5 * similarity(c.artists.join(" "), r.artist) : 0),
        }))
        .sort((a, b) => b.s - a.s);
      if (scored[0] && scored[0].s >= 0.6) {
        track = scored[0].c;
        matchNote = "Matched by title";
      } else {
        matchNote = "No match: pick the track manually or skip";
      }
    }
    if (track && seen.has(track.id)) continue; // duplicate from overlapping screenshots
    if (track) seen.add(track.id);
    rows.push({
      title: r.title,
      artist: r.artist,
      bpm: r.bpm,
      keyRaw: r.key,
      key: parseKey(r.key),
      trackId: track?.id ?? null,
      matchNote,
    });
  }
  return rows;
}
