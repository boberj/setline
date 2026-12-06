import { useEffect, useRef, useState } from "react";
import { formatDuration } from "../../shared/music";
import type { ListRequest, ListSummary } from "../addRequest";
import { usePlayer } from "../player";
import type { RowSelection } from "../rowSelection";
import type { Entry, Group } from "../setModel";
import { AddButton } from "./AddMenu";
import { artistLine, EnergyMeter, KeyBadge } from "./bits";
import { PlayButton, usePlayTrack } from "./PlayerBar";
import { TagChips } from "./Tags";

/**
 * The right half of the full-width set builder (library hidden): lists of
 * tracks pulled out of the set. Tracks move here by dragging and leave the set;
 * dragging them back returns them. A list can be pushed to Spotify as its own
 * playlist ("<set name> – <list name>"), or dragged into the set by its ⠿ to
 * become a section.
 *
 * Each track has the same ✓ "add to" button as the library: it shows every
 * list the track is in, and adds it to (or takes it out of) the set or any
 * other list without dragging.
 */

export interface RowHandlers {
  onRowPointerDown: (e: React.PointerEvent, list: string, uid: string) => void;
  onRowClick: (e: React.MouseEvent, list: string, uid: string) => void;
  onListKeyDown: (e: React.KeyboardEvent, list: string) => void;
  onRemove: (list: string, uid: string) => void;
  /** Rows currently being dragged (drawn faded). */
  dragging: Set<string>;
}

export function Sublists({
  lists,
  setName,
  sel,
  rows,
  newActive,
  draggingGroup,
  pushingId,
  focusGroup,
  message,
  onNew,
  onGroupPointerDown,
  onRename,
  onPush,
  onDelete,
  listSummaries,
  onRequest,
}: {
  lists: Group[];
  setName: string;
  sel: RowSelection;
  rows: RowHandlers;
  /** Tracks are being dragged over "+ New sublist". */
  newActive: boolean;
  draggingGroup: string | null;
  pushingId: string | null;
  /** A list whose name field should take focus (just created). */
  focusGroup: string | null;
  message: string | null;
  onNew: () => void;
  onGroupPointerDown: (e: React.PointerEvent, id: string) => void;
  onRename: (id: string, name: string) => void;
  onPush: (id: string) => void;
  onDelete: (id: string) => void;
  listSummaries: ListSummary[] | null;
  onRequest: (r: ListRequest) => void;
}) {
  return (
    <div className="sublists-col" data-zone="sublists" data-scroll>
      <div className="panel-head">
        <h2>Sublists</h2>
        <span className="muted small-text">saved with “{setName}”</span>
      </div>
      {message && (
        <div className="notice" role="status">
          {message}
        </div>
      )}
      <button className={`new-sublist ${newActive ? "active" : ""}`} data-drop="new" onClick={onNew}>
        <strong>+ New sublist</strong>
        <span>{newActive ? "Drop to start a new list" : "or drop tracks here to start a new list"}</span>
      </button>
      {lists.map((g) => (
        <SublistCard
          key={g.id}
          group={g}
          setName={setName}
          sel={sel}
          rows={rows}
          faded={draggingGroup === g.id}
          pushing={pushingId === g.id}
          autoFocus={focusGroup === g.id}
          onGroupPointerDown={onGroupPointerDown}
          onRename={onRename}
          onPush={onPush}
          onDelete={onDelete}
          listSummaries={listSummaries}
          onRequest={onRequest}
        />
      ))}
      <p className="muted hint">
        Drag tracks from the set into a list (they leave the set) and back the same way. Drag a list by its ⠿ into the set to
        make it a section.
      </p>
    </div>
  );
}

function SublistCard({
  group: g,
  setName,
  sel,
  rows,
  faded,
  pushing,
  autoFocus,
  onGroupPointerDown,
  onRename,
  onPush,
  onDelete,
  listSummaries,
  onRequest,
}: {
  group: Group;
  setName: string;
  sel: RowSelection;
  rows: RowHandlers;
  faded: boolean;
  pushing: boolean;
  autoFocus: boolean;
  onGroupPointerDown: (e: React.PointerEvent, id: string) => void;
  onRename: (id: string, name: string) => void;
  onPush: (id: string) => void;
  onDelete: (id: string) => void;
  listSummaries: ListSummary[] | null;
  onRequest: (r: ListRequest) => void;
}) {
  const player = usePlayer();
  const playTrack = usePlayTrack();
  const trackIds = g.entries.map((e) => e.track.id);
  const total = g.entries.reduce((sum, e) => sum + e.track.durationMs, 0);
  const named = g.name.trim();
  const pushTitle = !named
    ? "Name the list first"
    : !g.entries.length
      ? "The list is empty"
      : `${g.spotifyPlaylistId ? "Updates" : "Creates"} the Spotify playlist “${setName} – ${named}”`;

  return (
    <div className={`sublist ${faded ? "being-dragged" : ""}`} data-card={g.id} data-list={g.id} data-count={g.entries.length}>
      <div className="sublist-head" onPointerDown={(e) => onGroupPointerDown(e, g.id)}>
        <span className="handle" title="Drag into the set to make this list a section, or up/down to reorder lists">
          ⠿
        </span>
        <GroupName value={g.name} placeholder="Name this list" autoFocus={autoFocus} onSave={(name) => onRename(g.id, name)} />
        <span className="muted small-text nowrap">
          {g.entries.length} track{g.entries.length === 1 ? "" : "s"} · {formatDuration(total)}
        </span>
        <button className="small nowrap" disabled={!named || !g.entries.length || pushing} title={pushTitle} onClick={() => onPush(g.id)}>
          {pushing ? "Pushing…" : g.spotifyPlaylistId ? "⇡ Update" : "⇡ Push"}
        </button>
        {g.spotifyPlaylistId && (
          <a href={`https://open.spotify.com/playlist/${g.spotifyPlaylistId}`} target="_blank" rel="noreferrer" aria-label="Open in Spotify">
            ↗
          </a>
        )}
        <button className="small danger" onClick={() => onDelete(g.id)}>
          Delete
        </button>
      </div>
      <ol className="sublist-rows" tabIndex={0} onKeyDown={(e) => rows.onListKeyDown(e, g.id)} aria-label={`Tracks in ${named || "untitled list"}`}>
        {g.entries.map((e: Entry, i) => (
          <li
            key={e.uid}
            id={`set-row-${e.uid}`}
            data-row=""
            data-index={i}
            className={[
              "sublist-row",
              sel.list === g.id && sel.uids.has(e.uid) && "selected",
              player.now?.trackId === e.track.id && "playing",
              rows.dragging.has(e.uid) && "being-dragged",
            ]
              .filter(Boolean)
              .join(" ")}
            onPointerDown={(ev) => rows.onRowPointerDown(ev, g.id, e.uid)}
            onClick={(ev) => rows.onRowClick(ev, g.id, e.uid)}
            onDoubleClick={(ev) => {
              if (!(ev.target as HTMLElement).closest("button")) playTrack(trackIds, i);
            }}
          >
            <span className="handle" aria-hidden>
              ⠿
            </span>
            <PlayButton trackIds={trackIds} index={i} label={e.track.name} />
            <span className="set-title">
              {e.track.name}
              <span className="muted"> – {artistLine(e.track)}</span>
            </span>
            <TagChips track={e.track} max={2} />
            <KeyBadge code={e.track.key} />
            <span className="num">{e.track.bpm != null ? e.track.bpm.toFixed(e.track.bpm % 1 ? 1 : 0) : "–"}</span>
            <EnergyMeter value={e.track.energy} compact />
            {/* Always ✓: the track is in this list, so it's "used". */}
            <AddButton track={e.track} lists={listSummaries} used onRequest={onRequest} />
            <button className="remove" onClick={() => rows.onRemove(g.id, e.uid)} aria-label={`Remove ${e.track.name} from this list`}>
              ×
            </button>
          </li>
        ))}
        {g.entries.length === 0 && <li className="sublist-empty">Drop tracks here</li>}
      </ol>
    </div>
  );
}

/**
 * A list's or section's name, edited in place: saved on Enter or when the
 * field loses focus; Esc puts the old name back.
 */
export function GroupName({
  value,
  placeholder,
  autoFocus = false,
  onSave,
}: {
  value: string;
  placeholder: string;
  autoFocus?: boolean;
  onSave: (name: string) => void;
}) {
  const [text, setText] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  return (
    <input
      ref={ref}
      className="group-name"
      value={text}
      placeholder={placeholder}
      aria-label={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text.trim() !== value && onSave(text.trim())}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          setText(value);
          e.currentTarget.blur();
        }
        e.stopPropagation(); // typing a name mustn't trigger the list's keyboard shortcuts
      }}
    />
  );
}

/** Deleting a list that still has tracks: ask whether they go back to the set. */
export function DeleteSublistDialog({
  group,
  onChoose,
}: {
  group: Group;
  onChoose: (choice: "back" | "discard" | "cancel") => void;
}) {
  const n = group.entries.length;
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  return (
    <div className="modal-backdrop" onClick={() => onChoose("cancel")}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-sublist-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && onChoose("cancel")}
      >
        <h3 id="delete-sublist-title">Delete “{group.name.trim() || "Untitled list"}”?</h3>
        <p>
          It holds {n} track{n === 1 ? "" : "s"}. Move them back to the end of the set, or delete them with the list? (They stay in
          your library either way.)
        </p>
        <div className="modal-actions">
          <button ref={first} className="primary" onClick={() => onChoose("back")}>
            Move {n} track{n === 1 ? "" : "s"} back to the set
          </button>
          <button className="danger" onClick={() => onChoose("discard")}>
            Delete the tracks too
          </button>
          <button className="link-plain" onClick={() => onChoose("cancel")}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
