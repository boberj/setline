import { describe, expect, it } from "vitest";
import {
  bpmInRange,
  bpmRelation,
  camelotFromPitchClass,
  camelotToMusical,
  harmonicSort,
  keyRelation,
  parseKey,
  suggestNext,
} from "../src/shared/music";

describe("parseKey", () => {
  it.each([
    ["8A", "8A"],
    ["08a", "8A"],
    ["12B", "12B"],
    ["Am", "8A"],
    ["A minor", "8A"],
    ["C", "8B"],
    ["C major", "8B"],
    ["Cmaj", "8B"],
    ["F#m", "11A"],
    ["F♯ minor", "11A"],
    ["Bb", "6B"],
    ["E♭m", "2A"],
    ["Db Major", "3B"],
    ["G#m", "1A"],
    ["Abm", "1A"],
    ["1d", "8B"], // Open Key
    ["1m", "8A"],
    ["6m", "1A"],
  ])("%s → %s", (input, expected) => {
    expect(parseKey(input)).toBe(expected);
  });

  it("returns null for nonsense", () => {
    expect(parseKey("")).toBeNull();
    expect(parseKey("13A")).toBeNull();
    expect(parseKey("H minor")).toBeNull();
    expect(parseKey("unknown")).toBeNull();
  });
});

describe("camelotFromPitchClass (ReccoBeats / old Spotify encoding)", () => {
  it("maps pitch class + mode", () => {
    expect(camelotFromPitchClass(9, 0)).toBe("8A"); // A minor
    expect(camelotFromPitchClass(0, 1)).toBe("8B"); // C major
    expect(camelotFromPitchClass(2, 1)).toBe("10B"); // D major
    expect(camelotFromPitchClass(-1, 1)).toBeNull(); // no key detected
  });
  it("round-trips through the musical names", () => {
    for (let pc = 0; pc < 12; pc++) {
      for (const mode of [0, 1]) {
        const code = camelotFromPitchClass(pc, mode)!;
        expect(parseKey(camelotToMusical(code))).toBe(code);
      }
    }
  });
});

describe("keyRelation", () => {
  it("scores the classic compatible moves", () => {
    expect(keyRelation("8A", "8A")!.score).toBe(3);
    expect(keyRelation("8A", "8B")!.label).toBe("Relative major");
    expect(keyRelation("8A", "9A")!.score).toBe(2.5);
    expect(keyRelation("12A", "1A")!.score).toBe(2.5); // wraps around the wheel
    expect(keyRelation("8A", "10A")!.label).toBe("+2 energy boost");
    expect(keyRelation("8A", "3A")!.label).toBe("+1 semitone lift");
    expect(keyRelation("8A", "2B")!.score).toBe(0);
    expect(keyRelation(null, "8A")).toBeNull();
  });
});

describe("bpmRelation", () => {
  it("handles half/double time", () => {
    const r = bpmRelation(140, 70)!;
    expect(r.halfDouble).toBe(true);
    expect(r.score).toBe(3);
  });
  it("computes the pitch change", () => {
    const r = bpmRelation(124, 128)!;
    expect(r.pct).toBeCloseTo(3.23, 1);
    expect(r.score).toBe(2);
  });
  it("bpmInRange accepts half/double", () => {
    expect(bpmInRange(64, 120, 130)).toBe(true);
    expect(bpmInRange(64, 120, 130, false)).toBe(false);
    expect(bpmInRange(null, null, null)).toBe(true);
  });
});

describe("suggestNext / harmonicSort", () => {
  const t = (id: string, bpm: number, key: string, energy: number) => ({ id, bpm, key, energy });
  const pool = [t("clash", 124, "2B", 6), t("perfect", 124, "8A", 6), t("adjacent", 125, "9A", 7)];

  it("ranks the most compatible track first", () => {
    const ranked = suggestNext({ bpm: 124, key: "8A", energy: 6 }, pool);
    expect(ranked[0]!.track.id).toBe("perfect");
    expect(ranked.at(-1)!.track.id).toBe("clash");
  });

  it("energy direction 'up' prefers a lift", () => {
    const ranked = suggestNext({ bpm: 124, key: "8A", energy: 6 }, [t("same", 124, "8A", 4), t("lift", 124, "9A", 7)], "up");
    expect(ranked[0]!.track.id).toBe("lift");
  });

  it("keeps the opener and chains compatible keys", () => {
    const sorted = harmonicSort([t("open", 122, "8A", 4), t("far", 122, "3B", 5), t("next", 122, "9A", 5), t("then", 123, "10A", 6)]);
    expect(sorted.map((x) => x.id)).toEqual(["open", "next", "then", "far"]);
  });
});
