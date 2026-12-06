import { describe, expect, it } from "vitest";
import { beatportKey, pickBeatportTrack, spotifyMixName, type BeatportTrack } from "../src/server/beatportMatch";

// The track we're looking up, as Spotify describes it: 6:12 long.
const track = { name: "Afterglow - Extended Mix", artists: ["Tomo Ri"], durationMs: 372_000, isrc: null };

const bp = (over: Partial<BeatportTrack>): BeatportTrack => ({
  id: 100,
  name: "Afterglow",
  mix_name: "Extended Mix",
  slug: "afterglow",
  artists: [{ name: "Tomo Ri" }],
  length_ms: 372_500,
  bpm: 124,
  key: { name: "A Minor", camelot_number: 8, camelot_letter: "A" },
  genre: { name: "Deep House" },
  sub_genre: null,
  publish_date: "2021-04-02",
  ...over,
});

describe("reading a Spotify title's mix name", () => {
  it("finds it after a dash or in brackets, and is empty when there's none", () => {
    expect(spotifyMixName("Afterglow - Extended Mix")).toBe("extended mix");
    expect(spotifyMixName("Afterglow (Mira Kessel Remix)")).toBe("mira kessel remix");
    expect(spotifyMixName("Afterglow (feat. Lune)")).toBe("");
    expect(spotifyMixName("Afterglow")).toBe("");
  });
});

describe("Beatport keys", () => {
  it("uses the Camelot code when given, else the key's name", () => {
    expect(beatportKey({ name: "A Minor", camelot_number: 8, camelot_letter: "A" })).toBe("8A");
    expect(beatportKey({ name: "Eb Major" })).toBe("5B");
    expect(beatportKey({ name: "F# Minor" })).toBe("11A");
    expect(beatportKey(null)).toBeNull();
  });
});

describe("picking the Beatport track", () => {
  it("reads BPM, key, genre and sub-genre, and links the track page", () => {
    const hit = pickBeatportTrack([bp({ sub_genre: { name: "Deep Tech" } })], track, false);
    expect(hit).toEqual({
      bpm: 124,
      key: "8A",
      tags: ["Deep House", "Deep Tech"],
      match: { title: "Tomo Ri - Afterglow (Extended Mix)", year: 2021, url: "https://www.beatport.com/track/afterglow/100" },
    });
  });

  it("prefers the version whose length matches Spotify's, then the same mix name", () => {
    const radio = bp({ id: 1, mix_name: "Radio Edit", length_ms: 201_000, bpm: 124 });
    const remix = bp({ id: 2, mix_name: "Someone Remix", length_ms: 400_000, bpm: 126 });
    const extended = bp({ id: 3 });
    expect(pickBeatportTrack([radio, remix, extended], track, false)?.match.url).toMatch(/\/3$/);
    // No length match at all: the same mix name still identifies it.
    const noLength = bp({ id: 4, length_ms: null });
    expect(pickBeatportTrack([radio, noLength], track, false)?.match.url).toMatch(/\/4$/);
  });

  it("treats Beatport's 'Original Mix' as a Spotify title without a mix name", () => {
    const plain = { ...track, name: "Afterglow", durationMs: 0 };
    expect(pickBeatportTrack([bp({ mix_name: "Original Mix" })], plain, false)).not.toBeNull();
  });

  it("refuses another artist's track, another title, or a version that is only a guess", () => {
    expect(pickBeatportTrack([bp({ artists: [{ name: "Someone Else" }] })], track, false)).toBeNull();
    expect(pickBeatportTrack([bp({ name: "Afterglow Part 2" })], track, false)).toBeNull();
    expect(pickBeatportTrack([bp({ mix_name: "Dub", length_ms: 300_000 })], track, false)).toBeNull();
  });

  it("trusts an ISRC match even when names differ, and takes the earliest release", () => {
    const comp = bp({ id: 7, name: "Afterglow (Mixed)", artists: [{ name: "Various" }], publish_date: "2023-01-01" });
    const original = bp({ id: 8, name: "Afterglow (Mixed)", artists: [{ name: "Various" }], publish_date: "2021-04-02" });
    expect(pickBeatportTrack([comp, original], track, true)?.match.url).toMatch(/\/8$/);
  });

  it("skips results without BPM or key", () => {
    expect(pickBeatportTrack([bp({ bpm: null, key: null })], track, true)).toBeNull();
  });
});
