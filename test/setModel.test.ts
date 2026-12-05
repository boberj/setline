import { describe, expect, it } from "vitest";
import type { SetDetail, TrackView } from "../src/shared/types";
import {
  addToSublist,
  createSublist,
  deleteSublist,
  findGroup,
  fromDetail,
  insertTracks,
  keyboardMove,
  moveGroup,
  moveTracks,
  removeEntry,
  removeTrackFrom,
  SET,
  snapOutsideSections,
  sublists,
  toSaveBody,
  ungroup,
  updateGroup,
  type SetModel,
} from "../src/web/setModel";

// Tracks only need an id and name here; the rest of TrackView is irrelevant to the model.
const t = (id: string) => ({ id, name: id }) as TrackView;

/** A set A B [C D] E (C, D in section "s1") with a sublist "L" holding X Y. */
function model(): SetModel {
  const detail = {
    tracks: ["A", "B", "C", "D", "E"].map(t),
    sectionIds: [null, null, "s1", "s1", null],
    groups: [
      { id: "L", kind: "sublist", name: "Maybes", collapsed: false, spotifyPlaylistId: "pl9", tracks: [t("X"), t("Y")] },
      { id: "s1", kind: "section", name: "Peak", collapsed: false, spotifyPlaylistId: null, tracks: [] },
    ],
  } as unknown as SetDetail;
  return fromDetail(detail);
}

const names = (m: SetModel, list = SET) =>
  (list === SET ? m.entries : findGroup(m, list)!.entries).map((e) => e.track.id + (e.section ? `:${e.section}` : "")).join(" ");
const uidsOf = (m: SetModel, ids: string[], list = SET) =>
  (list === SET ? m.entries : findGroup(m, list)!.entries).filter((e) => ids.includes(e.track.id)).map((e) => e.uid);

describe("moving tracks", () => {
  it("moves set tracks into a sublist (they leave the set)", () => {
    const m = model();
    const n = moveTracks(m, SET, uidsOf(m, ["A", "E"]), "L", 1);
    expect(names(n)).toBe("B C:s1 D:s1");
    expect(names(n, "L")).toBe("X A E Y");
  });

  it("starts a new unnamed list, shown first", () => {
    const m = model();
    const n = moveTracks(m, SET, uidsOf(m, ["B"]), { newList: "N" }, 0);
    expect(sublists(n).map((g) => [g.id, g.name])).toEqual([["N", ""], ["L", "Maybes"]]);
    expect(names(n, "N")).toBe("B");
    expect(names(n)).toBe("A C:s1 D:s1 E");
  });

  it("takes section membership off tracks that leave the set", () => {
    const m = model();
    const n = moveTracks(m, SET, uidsOf(m, ["C"]), "L", 0);
    expect(names(n, "L")).toBe("C X Y");
    expect(names(n)).toBe("A B D:s1 E");
  });

  it("removes a section once its last track has left", () => {
    const m = model();
    const n = moveTracks(m, SET, uidsOf(m, ["C", "D"]), "L", 2);
    expect(findGroup(n, "s1")).toBeUndefined();
    expect(names(n)).toBe("A B E");
  });

  it("moves sublist tracks back into the set, into a section if asked", () => {
    const m = model();
    const n = moveTracks(m, "L", uidsOf(m, ["Y"], "L"), SET, 3, "s1");
    expect(names(n)).toBe("A B C:s1 Y:s1 D:s1 E");
    expect(names(n, "L")).toBe("X");
  });

  it("reorders within one list, accounting for the rows taken out", () => {
    const m = model();
    // Move A and B to just before E (index 4 in the original order).
    const n = moveTracks(m, SET, uidsOf(m, ["A", "B"]), SET, 4, null);
    expect(names(n)).toBe("C:s1 D:s1 A B E");
  });
});

describe("moving groups", () => {
  it("turns a sublist into a section of the set, keeping its Spotify link", () => {
    const m = model();
    const n = moveGroup(m, "L", { list: "set", index: 1 });
    expect(names(n)).toBe("A X:L Y:L B C:s1 D:s1 E");
    expect(findGroup(n, "L")).toMatchObject({ kind: "section", name: "Maybes", spotifyPlaylistId: "pl9", entries: [] });
    expect(sublists(n)).toEqual([]);
  });

  it("never drops a section inside another section", () => {
    const m = model();
    const n = moveGroup(m, "L", { list: "set", index: 3 }); // between C and D
    expect(names(n)).toBe("A B C:s1 D:s1 X:L Y:L E");
  });

  it("moves a section as one block", () => {
    const m = model();
    expect(names(moveGroup(m, "s1", { list: "set", index: 0 }))).toBe("C:s1 D:s1 A B E");
    expect(names(moveGroup(m, "s1", { list: "set", index: 5 }))).toBe("A B E C:s1 D:s1");
    // Onto itself: nothing changes.
    expect(names(moveGroup(m, "s1", { list: "set", index: 3 }))).toBe(names(m));
  });

  it("turns a section back into a sublist", () => {
    const m = model();
    const n = moveGroup(m, "s1", { list: "sublists", position: 1 });
    expect(names(n)).toBe("A B E");
    expect(sublists(n).map((g) => g.id)).toEqual(["L", "s1"]);
    expect(names(n, "s1")).toBe("C D");
  });

  it("reorders sublists", () => {
    let m = createSublist(model(), "N"); // N, L
    m = moveGroup(m, "N", { list: "sublists", position: 2 });
    expect(sublists(m).map((g) => g.id)).toEqual(["L", "N"]);
  });
});

describe("other edits", () => {
  it("ungroups a section in place", () => {
    const n = ungroup(model(), "s1");
    expect(names(n)).toBe("A B C D E");
    expect(findGroup(n, "s1")).toBeUndefined();
  });

  it("deletes a sublist, moving its tracks back or discarding them", () => {
    expect(names(deleteSublist(model(), "L", "back"))).toBe("A B C:s1 D:s1 E X Y");
    const gone = deleteSublist(model(), "L", "discard");
    expect(names(gone)).toBe("A B C:s1 D:s1 E");
    expect(sublists(gone)).toEqual([]);
  });

  it("adds library tracks to a sublist, or to a new one", () => {
    expect(names(addToSublist(model(), "L", [t("Z")], 1), "L")).toBe("X Z Y");
    const n = addToSublist(model(), { newList: "N" }, [t("Z"), t("W")], 0);
    expect(sublists(n).map((g) => g.id)).toEqual(["N", "L"]);
    expect(names(n, "N")).toBe("Z W");
    expect(names(n)).toBe(names(model())); // the set is untouched
  });

  it("takes every copy of a track out of one list, leaving the others alone", () => {
    let m = insertTracks(model(), [t("A")], 5, null); // A B C D E A
    m = addToSublist(m, "L", [t("A")], 0); // L: A X Y
    expect(names(removeTrackFrom(m, SET, "A"))).toBe("B C:s1 D:s1 E");
    expect(names(removeTrackFrom(m, SET, "A"), "L")).toBe("A X Y");
    expect(names(removeTrackFrom(m, "L", "A"), "L")).toBe("X Y");
    // A section that loses its last track disappears.
    const n = removeTrackFrom(removeTrackFrom(model(), SET, "C"), SET, "D");
    expect(findGroup(n, "s1")).toBeUndefined();
  });

  it("inserts library tracks and removes rows", () => {
    const m = insertTracks(model(), [t("Z")], 3, "s1");
    expect(names(m)).toBe("A B C:s1 Z:s1 D:s1 E");
    expect(names(removeEntry(m, "L", uidsOf(m, ["X"], "L")[0]!), "L")).toBe("Y");
  });

  it("renames and collapses, and saves everything", () => {
    const m = updateGroup(updateGroup(model(), "L", { name: "Peak alternatives" }), "s1", { collapsed: true });
    expect(toSaveBody(m)).toEqual({
      trackIds: ["A", "B", "C", "D", "E"],
      sectionIds: [null, null, "s1", "s1", null],
      groups: [
        { id: "L", kind: "sublist", name: "Peak alternatives", collapsed: false, trackIds: ["X", "Y"] },
        { id: "s1", kind: "section", name: "Peak", collapsed: true, trackIds: [] },
      ],
    });
  });

  it("snaps an index out of the middle of a section", () => {
    const m = model();
    expect(snapOutsideSections(m.entries, 3)).toBe(4);
    expect(snapOutsideSections(m.entries, 2)).toBe(2); // right before the section is fine
  });
});

describe("keyboard reordering", () => {
  const up = (m: SetModel, id: string) => keyboardMove(m, SET, uidsOf(m, [id]), -1);
  const down = (m: SetModel, id: string) => keyboardMove(m, SET, uidsOf(m, [id]), 1);

  it("moves within a section and keeps it", () => {
    expect(names(up(model(), "D"))).toBe("A B D:s1 C:s1 E");
  });
  it("leaves a section by stepping past its edge", () => {
    expect(names(up(model(), "C"))).toBe("A C B D:s1 E");
    expect(names(down(model(), "D"))).toBe("A B C:s1 E D");
  });
  it("joins a section when it lands between two of its tracks (a section never splits)", () => {
    expect(names(down(model(), "B"))).toBe("A C:s1 B:s1 D:s1 E");
  });
  it("stops at the ends", () => {
    const m = model();
    expect(up(m, "A")).toBe(m);
    expect(down(m, "E")).toBe(m);
  });
  it("moves several rows together in a sublist", () => {
    const m = model();
    expect(names(keyboardMove(m, "L", uidsOf(m, ["X"], "L"), 1), "L")).toBe("Y X");
  });
});
