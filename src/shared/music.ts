/**
 * Music-theory helpers shared by the server and the browser.
 *
 * Everything key-related is normalised to the **Camelot wheel** notation that
 * most DJ software uses (e.g. "8A" = A minor, "8B" = C major). The wheel is laid
 * out so that harmonically compatible keys sit next to each other:
 *
 *   - same code            → identical key            (perfect blend)
 *   - same number, A↔B     → relative major/minor     (smooth, mood change)
 *   - number ±1, same letter → a fifth up/down        (smooth)
 *   - number +2, same letter → "energy boost"         (noticeable lift)
 *   - number +7, same letter → one semitone up        (classic "key change" lift)
 *   - anything else        → likely to clash
 *
 * Data arrives in many notations: Spotify Mix-mode screenshots ("A minor",
 * "8A"?), ReccoBeats (pitch class 0–11 plus mode 0/1, the same encoding Spotify's
 * old audio-features endpoint used), GetSongBPM ("Am", or Open Key "1m"). The
 * parsers below turn all of them into one Camelot string.
 */

export type Camelot = `${number}${"A" | "B"}`;

/** Pitch classes: C=0, C#/Db=1 … B=11. */
const NOTE_TO_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/**
 * Camelot number for each pitch class. Index = pitch class.
 * Major keys use the "B" ring, minor keys the "A" ring.
 */
const MAJOR_PC_TO_NUM = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const MINOR_PC_TO_NUM = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];

/** Human-readable names, used in tooltips. Index = Camelot number − 1. */
const MAJOR_NAMES = ["B", "F♯", "D♭", "A♭", "E♭", "B♭", "F", "C", "G", "D", "A", "E"];
const MINOR_NAMES = ["A♭m", "E♭m", "B♭m", "Fm", "Cm", "Gm", "Dm", "Am", "Em", "Bm", "F♯m", "C♯m"];

/** Build a Camelot code from a pitch class (0–11) and mode (1 = major, 0 = minor). */
export function camelotFromPitchClass(pc: number, mode: number): Camelot | null {
  if (!Number.isInteger(pc) || pc < 0 || pc > 11) return null; // -1 means "no key detected"
  const num = mode === 1 ? MAJOR_PC_TO_NUM[pc] : MINOR_PC_TO_NUM[pc];
  return `${num}${mode === 1 ? "B" : "A"}` as Camelot;
}

/** Split "8A" into { num: 8, letter: "A" }. Returns null for anything invalid. */
export function splitCamelot(code: string | null | undefined): { num: number; letter: "A" | "B" } | null {
  if (!code) return null;
  const m = /^(\d{1,2})([AB])$/.exec(code);
  if (!m) return null;
  const num = Number(m[1]);
  if (num < 1 || num > 12) return null;
  return { num, letter: m[2] as "A" | "B" };
}

/** "8A" → "Am". Useful for tooltips so DJs who think in note names can read it. */
export function camelotToMusical(code: string | null | undefined): string | null {
  const c = splitCamelot(code);
  if (!c) return null;
  return (c.letter === "A" ? MINOR_NAMES : MAJOR_NAMES)[c.num - 1] ?? null;
}

/**
 * Parse a key written in (almost) any common notation and return Camelot.
 *
 * Accepted examples: "8A", "08a", "12B", "1m"/"1d" (Open Key), "Am", "A minor",
 * "A min", "C", "C major", "Cmaj", "F#m", "F♯ minor", "Bb", "E♭m", "Db Major".
 * Returns null when the text can't be understood, so callers can flag it.
 */
export function parseKey(input: string | null | undefined): Camelot | null {
  if (!input) return null;
  const s = input.trim().replace(/♯/g, "#").replace(/♭/g, "b").replace(/\s+/g, " ");

  // Camelot: number 1–12 followed by A or B.
  const camelot = /^0?(\d{1,2})\s?([ABab])$/.exec(s);
  if (camelot) {
    const num = Number(camelot[1]);
    if (num >= 1 && num <= 12) return `${num}${camelot[2]!.toUpperCase()}` as Camelot;
  }

  // Open Key (Traktor / GetSongBPM): 1d = C major = 8B, 1m = A minor = 8A.
  // Open Key is the Camelot wheel rotated by 7 steps.
  const openKey = /^(\d{1,2})\s?([dm])$/i.exec(s);
  if (openKey) {
    const n = Number(openKey[1]);
    if (n >= 1 && n <= 12) {
      const num = ((n + 6) % 12) + 1;
      return `${num}${openKey[2]!.toLowerCase() === "d" ? "B" : "A"}` as Camelot;
    }
  }

  // Musical notation: letter, optional accidental, optional mode word.
  const musical = /^([A-Ga-g])\s?([#b]?)\s?(.*)$/.exec(s);
  if (musical) {
    const letter = musical[1]!.toUpperCase();
    let pc = NOTE_TO_PC[letter]!;
    if (musical[2] === "#") pc += 1;
    if (musical[2] === "b") pc -= 1;
    pc = (pc + 12) % 12;
    const modeWord = musical[3]!.trim().toLowerCase().replace(/\.$/, "");
    if (["", "maj", "major", "ma", "dur"].includes(modeWord)) return camelotFromPitchClass(pc, 1);
    if (["m", "min", "minor", "mi", "moll", "-"].includes(modeWord)) return camelotFromPitchClass(pc, 0);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Transition scoring
// ---------------------------------------------------------------------------

export interface KeyRelation {
  /** 0 (clash) … 3 (same key). */
  score: number;
  label: string;
}

/** How well does key `b` follow key `a` on the Camelot wheel? */
export function keyRelation(a: string | null | undefined, b: string | null | undefined): KeyRelation | null {
  const ka = splitCamelot(a);
  const kb = splitCamelot(b);
  if (!ka || !kb) return null;
  // Steps clockwise from a to b around the 12-hour wheel.
  const step = (kb.num - ka.num + 12) % 12;
  const sameLetter = ka.letter === kb.letter;
  if (step === 0 && sameLetter) return { score: 3, label: "Same key" };
  if (step === 0) return { score: 2.5, label: ka.letter === "A" ? "Relative major" : "Relative minor" };
  if (sameLetter && step === 1) return { score: 2.5, label: "+1 (fifth up)" };
  if (sameLetter && step === 11) return { score: 2.5, label: "−1 (fifth down)" };
  // "Diagonal" moves (e.g. 8A→9B) are a common, slightly riskier technique.
  if (!sameLetter && (step === 1 || step === 11)) return { score: 1.5, label: "Diagonal" };
  if (sameLetter && step === 2) return { score: 1, label: "+2 energy boost" };
  if (sameLetter && step === 7) return { score: 1, label: "+1 semitone lift" };
  return { score: 0, label: "Key clash" };
}

export interface BpmRelation {
  /** 0 (needs a big pitch change) … 3 (practically the same tempo). */
  score: number;
  /** Percent tempo change needed to match b to a (after half/double-time fix). */
  pct: number;
  /** True when b is closer to a at half or double its tempo (e.g. 70 vs 140). */
  halfDouble: boolean;
  label: string;
}

/**
 * Compare tempos. DJs can beatmatch a track at half or double tempo, and BPM
 * detectors often report half/double values, so we compare against b, b×2 and
 * b÷2 and use whichever is closest.
 */
export function bpmRelation(a: number | null | undefined, b: number | null | undefined): BpmRelation | null {
  if (!a || !b) return null;
  const candidates = [
    { v: b, halfDouble: false },
    { v: b * 2, halfDouble: true },
    { v: b / 2, halfDouble: true },
  ];
  const best = candidates.reduce((x, y) => (Math.abs(y.v - a) < Math.abs(x.v - a) ? y : x));
  const pct = ((best.v - a) / a) * 100;
  const abs = Math.abs(pct);
  const score = abs <= 2 ? 3 : abs <= 4 ? 2 : abs <= 6 ? 1 : 0;
  const sign = pct > 0 ? "+" : pct < 0 ? "−" : "±";
  const label = `${sign}${abs.toFixed(1)}%${best.halfDouble ? " (half/double)" : ""}`;
  return { score, pct, halfDouble: best.halfDouble, label };
}

/** The musical attributes the set builder needs for each track. */
export interface MixAttrs {
  bpm: number | null;
  key: string | null;
  /** 1 (chill) … 10 (peak). */
  energy: number | null;
}

export type Verdict = "good" | "ok" | "bad" | "unknown";

export interface Transition {
  key: KeyRelation | null;
  bpm: BpmRelation | null;
  energyDelta: number | null;
  verdict: Verdict;
}

/** Summarise how well track `b` follows track `a`. */
export function transition(a: MixAttrs, b: MixAttrs): Transition {
  const key = keyRelation(a.key, b.key);
  const bpm = bpmRelation(a.bpm, b.bpm);
  const energyDelta = a.energy != null && b.energy != null ? b.energy - a.energy : null;
  let verdict: Verdict = "unknown";
  if (key || bpm) {
    // A missing value counts as "fine" so one known dimension can still drive the verdict.
    const k = key?.score ?? 2;
    const t = bpm?.score ?? 2;
    verdict = k >= 2.5 && t >= 2 ? "good" : k >= 1 && t >= 1 ? "ok" : "bad";
  }
  return { key, bpm, energyDelta, verdict };
}

export type EnergyDirection = "up" | "hold" | "down" | "any";

/**
 * A single number for "how good is `b` as the next track after `a`".
 * Weights: key compatibility matters most, tempo next, energy direction last.
 */
export function transitionScore(a: MixAttrs, b: MixAttrs, direction: EnergyDirection = "any"): number {
  const t = transition(a, b);
  let score = (t.key?.score ?? 1) * 2 + (t.bpm?.score ?? 1) * 1.5;
  if (direction !== "any" && t.energyDelta != null) {
    const d = t.energyDelta;
    if (direction === "up") score += d >= 0 && d <= 2 ? 2 : d > 2 ? 1 : -1;
    if (direction === "hold") score += Math.abs(d) <= 1 ? 2 : Math.abs(d) <= 2 ? 0.5 : -1;
    if (direction === "down") score += d <= 0 && d >= -2 ? 2 : d < -2 ? 1 : -1;
  }
  return score;
}

/** Rank `candidates` as possible next tracks after `from`, best first. */
export function suggestNext<T extends MixAttrs>(
  from: MixAttrs,
  candidates: T[],
  direction: EnergyDirection = "any",
  limit = 25,
): { track: T; score: number; transition: Transition }[] {
  return candidates
    .map((track) => ({ track, score: transitionScore(from, track, direction), transition: transition(from, track) }))
    .sort((x, y) => y.score - x.score)
    .slice(0, limit);
}

/**
 * Re-order a set so each track flows into the next as well as possible.
 * Greedy nearest-neighbour: keep the opener fixed, then repeatedly append the
 * remaining track with the best transition score. Not globally optimal, but
 * fast, predictable, and a good starting point for manual tweaking.
 */
export function harmonicSort<T extends MixAttrs>(tracks: T[], direction: EnergyDirection = "any"): T[] {
  if (tracks.length <= 2) return [...tracks];
  const remaining = tracks.slice(1);
  const ordered: T[] = [tracks[0]!];
  while (remaining.length) {
    const last = ordered[ordered.length - 1]!;
    let bestIdx = 0;
    let bestScore = -Infinity;
    remaining.forEach((t, i) => {
      const s = transitionScore(last, t, direction);
      if (s > bestScore) {
        bestScore = s;
        bestIdx = i;
      }
    });
    ordered.push(remaining.splice(bestIdx, 1)[0]!);
  }
  return ordered;
}

/** Does tempo `bpm` fall in [min, max], also accepting half/double time? */
export function bpmInRange(bpm: number | null, min: number | null, max: number | null, allowHalfDouble = true): boolean {
  if (min == null && max == null) return true;
  if (bpm == null) return false;
  const lo = min ?? 0;
  const hi = max ?? Infinity;
  const inRange = (v: number) => v >= lo && v <= hi;
  return inRange(bpm) || (allowHalfDouble && (inRange(bpm * 2) || inRange(bpm / 2)));
}

/** 245000 → "4:05". */
export function formatDuration(ms: number): string {
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
