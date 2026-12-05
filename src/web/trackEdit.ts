import type { TrackView } from "../shared/types";
import { api } from "./api";

/**
 * Save one field of a track's *manual* values while keeping the other manual
 * fields as they were (the server stores all three manual fields together).
 * An empty string clears the manual value for that field.
 */
export async function saveManualField(track: TrackView, field: "bpm" | "key" | "energy", raw: string): Promise<TrackView> {
  const current = track.bySource.manual ?? { bpm: null, key: null, energy: null };
  const next = { ...current };
  if (field === "key") {
    next.key = raw || null;
  } else {
    if (raw === "") next[field] = null;
    else {
      const n = Number(raw.replace(",", "."));
      if (!Number.isFinite(n)) throw new Error("Enter a number");
      next[field] = field === "energy" ? Math.round(n) : n;
    }
  }
  return api<TrackView>(`/api/tracks/${track.id}/attrs`, { method: "PUT", body: next });
}
