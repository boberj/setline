import type { TrackView } from "../shared/types";

/**
 * Dragging tracks from the library into the set uses the browser's native
 * drag and drop. (Moving rows within the set and its sublists uses pointer
 * events instead, see useRowDrag.ts, so the two don't interfere.)
 *
 * The browser only reveals a drag's *data* on drop, not while hovering, so we
 * mark the drag with our own MIME type (to know it's ours during hover) and
 * keep the actual tracks here until the drop.
 */
export const TRACKS_MIME = "application/x-setline-tracks";

let dragged: TrackView[] | null = null;

export function startTrackDrag(e: React.DragEvent, tracks: TrackView[]): void {
  dragged = tracks;
  e.dataTransfer.effectAllowed = "copy";
  e.dataTransfer.setData(TRACKS_MIME, tracks.map((t) => t.id).join(","));
  // Plain text too, so dropping into a text editor gives a readable list.
  e.dataTransfer.setData("text/plain", tracks.map((t) => `${t.artists.join(", ")} – ${t.name}`).join("\n"));

  // A compact drag image ("3 tracks") instead of a ghost of the whole row.
  const badge = document.createElement("div");
  badge.className = "drag-badge";
  badge.textContent = tracks.length === 1 ? tracks[0]!.name : `${tracks.length} tracks`;
  document.body.appendChild(badge);
  e.dataTransfer.setDragImage(badge, 14, 14);
  setTimeout(() => badge.remove(), 0); // the browser has taken its snapshot by now
}

/** Is this drag carrying tracks from the library? (Safe to call during dragover.) */
export const isTrackDrag = (e: React.DragEvent): boolean => e.dataTransfer.types.includes(TRACKS_MIME);

/** Collect the dragged tracks on drop (and forget them). */
export function takeDraggedTracks(): TrackView[] | null {
  const tracks = dragged;
  dragged = null;
  return tracks;
}

export function endTrackDrag(): void {
  dragged = null;
}
