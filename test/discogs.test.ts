import { describe, expect, it } from "vitest";
import { pickRelease, type DiscogsResult } from "../src/server/discogs";

// The track we're tagging, as Spotify describes it.
const track = { name: "Afterglow (Extended Mix)", artists: ["Tomo Ri"], album: "Afterglow" };

const release = (over: Partial<DiscogsResult>): DiscogsResult => ({
  id: 1,
  type: "release",
  title: "Tomo Ri - Afterglow",
  year: "2019",
  format: ["Vinyl", "12\""],
  genre: ["Electronic"],
  style: ["Deep House"],
  uri: "/Tomo-Ri-Afterglow/release/1",
  ...over,
});

describe("picking a Discogs release", () => {
  it("prefers the artist's own release over a compilation", () => {
    const pick = pickRelease(
      [
        release({ id: 2, title: "Various - Summer Sessions", format: ["CD", "Compilation"], style: ["House", "Trance"], year: "2017" }),
        release({ id: 1 }),
      ],
      track,
    );
    expect(pick?.tags).toEqual(["Deep House"]);
    expect(pick?.match).toEqual({ title: "Tomo Ri - Afterglow", year: 2019, url: "https://www.discogs.com/Tomo-Ri-Afterglow/release/1" });
  });

  it("takes the earliest of equally good releases (the original, not a reissue)", () => {
    const pick = pickRelease(
      [release({ id: 3, year: "2023", style: ["Deep House", "Reissue Style"] }), release({ id: 1, year: "2019" })],
      track,
    );
    expect(pick?.match.year).toBe(2019);
  });

  it("ignores releases by other artists", () => {
    expect(pickRelease([release({ title: "Someone Else - Afterglow" })], track)).toBeNull();
  });

  it("only trusts a compilation when the search already filtered on the artist", () => {
    const comp = release({ title: "Various - Summer Sessions", format: ["Compilation"] });
    expect(pickRelease([comp], track, true)?.tags).toEqual(["Deep House"]);
    expect(pickRelease([comp], track, false)).toBeNull();
  });

  it("falls back to the broad genres when a release has no styles, and skips releases with neither", () => {
    expect(pickRelease([release({ style: [] })], track)?.tags).toEqual(["Electronic"]);
    expect(pickRelease([release({ style: [], genre: [] })], track)).toBeNull();
  });

  it("matches a featured artist and keeps at most six tags", () => {
    const many = ["A", "B", "C", "D", "E", "F", "G"];
    const pick = pickRelease([release({ title: "Mira Kessel & Tomo Ri - Afterglow", style: many })], track);
    expect(pick?.tags).toEqual(many.slice(0, 6));
  });
});
