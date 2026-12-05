/**
 * Text normalisation used to match track titles across sources that format
 * them differently. Spotify titles often carry suffixes that other sources omit:
 *   "Strobe - Radio Edit", "Losing It (Original Mix)", "Song (feat. X) - 2011 Remaster"
 * We strip those so "strobe" matches "Strobe - Radio Edit".
 *
 * Caveat: stripping also merges different versions (radio edit vs. extended
 * mix), which usually share key but can differ in BPM only by tempo-edits,
 * so this is acceptable for DJ purposes.
 */
export function normalizeTitle(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // drop accents: "Ólafur" → "Olafur"
    .toLowerCase()
    .replace(/\s+-\s+.*$/, "") // " - Radio Edit", " - Remastered 2011"
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ") // "(Original Mix)", "[feat. X]"
    .replace(/\b(feat|ft|featuring)\b.*$/, " ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Similarity between two strings in [0, 1], based on shared words (Jaccard
 * index of word sets). Good enough to confirm "this OCR'd title is this track".
 */
export function similarity(a: string, b: string): number {
  const wa = new Set(normalizeTitle(a).split(" ").filter(Boolean));
  const wb = new Set(normalizeTitle(b).split(" ").filter(Boolean));
  if (!wa.size || !wb.size) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared / (wa.size + wb.size - shared);
}
