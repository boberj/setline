import { useEffect, useMemo, useState } from "react";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { formatDuration, harmonicSort, suggestNext, transition, type EnergyDirection } from "../../shared/music";
import type { SetDetail, SetSummary, TrackView } from "../../shared/types";
import type { AddRequest } from "../addRequest";
import { api } from "../api";
import { artistLine, EnergyMeter, KeyBadge, TransitionInfo } from "./bits";
import { CurveChart } from "./CurveChart";

/**
 * The right half of the set builder: the running order of the current set.
 *
 * - Drag tracks (or use the keyboard: focus the ⠿ handle, Space, arrows) to reorder.
 * - Between every pair of tracks you see how well they mix: key relation on the
 *   Camelot wheel, the tempo change needed, and the energy step.
 * - Click a track to select it: "Suggest next" ranks library tracks that follow
 *   it well, and new tracks are inserted after it.
 * - "Harmonic sort" re-orders the whole set for smooth transitions (undoable).
 * - "Push to Spotify" saves the set as a private playlist in your account.
 */

/** A set entry with a stable key, because the same track may appear twice. */
interface Entry {
  uid: string;
  track: TrackView;
}

let uidCounter = 0;
const toEntries = (tracks: TrackView[]): Entry[] => tracks.map((track) => ({ uid: `e${++uidCounter}`, track }));

export function SetPanel({
  version,
  library,
  pendingAdd,
  onPendingHandled,
  onSelectionChange,
  onTrackIdsChange,
}: {
  version: number;
  /** All synced tracks: the pool for suggestions. */
  library: TrackView[];
  /** Tracks the library asked to add (handled here, then cleared). */
  pendingAdd: AddRequest | null;
  onPendingHandled: () => void;
  onSelectionChange: (track: TrackView | null) => void;
  onTrackIdsChange: (ids: Set<string>) => void;
}) {
  const [sets, setSets] = useState<SetSummary[]>([]);
  const [setId, setSetId] = useState<number | null>(() => Number(localStorage.getItem("currentSet")) || null);
  const [detail, setDetail] = useState<SetDetail | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [direction, setDirection] = useState<EnergyDirection>("any");
  const [undo, setUndo] = useState<Entry[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pushing, setPushing] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Load the list of sets, and the current set's contents.
  useEffect(() => {
    api<SetSummary[]>("/api/sets")
      .then((list) => {
        setSets(list);
        // Nothing chosen yet: open the most recently edited set.
        if (list[0]) setSetId((current) => current ?? list[0]!.id);
      })
      .catch(() => undefined);
  }, [version, detail?.updatedAt]);

  useEffect(() => {
    if (setId == null) {
      setDetail(null);
      setEntries([]);
      return;
    }
    localStorage.setItem("currentSet", String(setId));
    api<SetDetail>(`/api/sets/${setId}`)
      .then((d) => {
        setDetail(d);
        // Keep existing uids where possible so a reload doesn't disturb a drag.
        setEntries((prev) => {
          const pool = [...prev];
          return d.tracks.map((track) => {
            const i = pool.findIndex((e) => e.track.id === track.id);
            const reuse = i >= 0 ? pool.splice(i, 1)[0]! : null;
            return { uid: reuse?.uid ?? `e${++uidCounter}`, track };
          });
        });
      })
      .catch(() => setSetId(null));
  }, [setId, version]);

  const selectedEntry = entries.find((e) => e.uid === selected) ?? entries.at(-1) ?? null;

  useEffect(() => onSelectionChange(selectedEntry?.track ?? null), [selectedEntry?.track]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => onTrackIdsChange(new Set(entries.map((e) => e.track.id))), [entries]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Save the new order locally right away and to the server in the background. */
  const save = async (next: Entry[]) => {
    setEntries(next);
    if (setId == null) return;
    try {
      const d = await api<SetDetail>(`/api/sets/${setId}`, { method: "PUT", body: { trackIds: next.map((e) => e.track.id) } });
      setDetail(d);
    } catch (e) {
      setMessage((e as Error).message);
    }
  };

  const createSet = async (name: string, trackIds: string[] = []) => {
    const d = await api<SetDetail>("/api/sets", { body: { name, trackIds } });
    setEntries(toEntries(d.tracks));
    setSetId(d.id);
    return d;
  };

  /**
   * Insert tracks after the selected set track (or at the end), keeping their
   * order. Bulk adds skip tracks already in the set. With no set yet, a new
   * one is created (named after the playlist when a whole playlist is added).
   */
  const insert = async ({ tracks, skipExisting, setName }: AddRequest) => {
    const present = new Set(skipExisting ? entries.map((e) => e.track.id) : []);
    const toAdd = tracks.filter((t) => {
      if (present.has(t.id)) return false;
      if (skipExisting) present.add(t.id); // also drops repeats within the request
      return true;
    });
    const skipped = tracks.length - toAdd.length;
    if (!toAdd.length) {
      setMessage(tracks.length === 1 ? "That track is already in the set." : `All ${tracks.length} tracks are already in the set.`);
      return;
    }
    const summary =
      tracks.length > 1
        ? `Added ${toAdd.length} track${toAdd.length === 1 ? "" : "s"}${skipped ? ` (${skipped} already in the set were skipped)` : ""}.`
        : null;
    if (setId == null) {
      await createSet(setName ?? "New set", toAdd.map((t) => t.id));
      setMessage(summary);
      return;
    }
    const at = selectedEntry ? entries.indexOf(selectedEntry) + 1 : entries.length;
    const added = toAdd.map((track) => ({ uid: `e${++uidCounter}`, track }));
    const next = [...entries.slice(0, at), ...added, ...entries.slice(at)];
    // Select the last added track, so the next add continues after it.
    setSelected(added.at(-1)!.uid);
    setMessage(summary);
    await save(next);
  };

  // Handle "add" requests coming from the library table.
  useEffect(() => {
    if (!pendingAdd) return;
    void insert(pendingAdd);
    onPendingHandled();
  }, [pendingAdd]); // eslint-disable-line react-hooks/exhaustive-deps

  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = entries.findIndex((x) => x.uid === e.active.id);
    const to = entries.findIndex((x) => x.uid === e.over!.id);
    void save(arrayMove(entries, from, to));
  };

  const remove = (uid: string) => {
    if (selected === uid) setSelected(null);
    void save(entries.filter((e) => e.uid !== uid));
  };

  const doHarmonicSort = () => {
    setUndo(entries);
    const sorted = harmonicSort(
      entries.map((e) => ({ ...e.track, entry: e })),
      direction,
    ).map((t) => t.entry);
    void save(sorted);
  };

  const push = async () => {
    if (setId == null) return;
    setPushing(true);
    setMessage(null);
    try {
      const d = await api<SetDetail>(`/api/sets/${setId}/push`, { body: {} });
      setDetail(d);
      setMessage("Pushed to Spotify. Open it there and switch on Mix to fine-tune the transitions.");
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setPushing(false);
    }
  };

  const rename = async (name: string) => {
    if (!setId || !name.trim() || name === detail?.name) return;
    setDetail(await api<SetDetail>(`/api/sets/${setId}`, { method: "PUT", body: { name: name.trim() } }));
  };

  const removeSet = async () => {
    if (!setId || !confirm(`Delete the set "${detail?.name}"? (A playlist already pushed to Spotify is not touched.)`)) return;
    await api(`/api/sets/${setId}`, { method: "DELETE" });
    localStorage.removeItem("currentSet");
    setSetId(null);
    setSets(await api<SetSummary[]>("/api/sets"));
  };

  const suggestions = useMemo(() => {
    if (!selectedEntry) return [];
    const inSet = new Set(entries.map((e) => e.track.id));
    const pool = library.filter((t) => !inSet.has(t.id) && (t.bpm != null || t.key != null));
    return suggestNext(selectedEntry.track, pool, direction, 12);
  }, [selectedEntry, entries, library, direction]);

  const totalMs = entries.reduce((sum, e) => sum + e.track.durationMs, 0);
  const bpms = entries.map((e) => e.track.bpm).filter((b): b is number => b != null);
  const labels = entries.map((e) => `${e.track.name} – ${artistLine(e.track)}`);

  return (
    <section className="panel set-panel">
      <div className="panel-head">
        <h2>Set</h2>
        <div className="row gap">
          <select
            value={setId ?? ""}
            onChange={(e) => {
              setSelected(null);
              setUndo(null);
              setSetId(e.target.value ? Number(e.target.value) : null);
            }}
            aria-label="Current set"
          >
            <option value="">– choose a set –</option>
            {sets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.trackCount})
              </option>
            ))}
          </select>
          <button
            onClick={() => {
              const name = prompt("Name for the new set", "New set");
              if (name?.trim()) void createSet(name.trim());
            }}
          >
            + New set
          </button>
        </div>
      </div>

      {!detail ? (
        <div className="empty">
          Create a set with <strong>+ New set</strong>, or just press <strong>+</strong> on a track in the library.
        </div>
      ) : (
        <>
          <div className="set-meta row gap">
            <input
              key={detail.id}
              className="set-name"
              defaultValue={detail.name}
              onBlur={(e) => void rename(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
              aria-label="Set name"
            />
            <span className="muted">
              {entries.length} tracks · {formatDuration(totalMs)}
              {bpms.length > 0 && ` · ${Math.round(Math.min(...bpms))}–${Math.round(Math.max(...bpms))} BPM`}
            </span>
          </div>
          <div className="row gap wrap">
            <label>
              Energy plan
              <select value={direction} onChange={(e) => setDirection(e.target.value as EnergyDirection)}>
                <option value="any">ignore energy</option>
                <option value="up">build up</option>
                <option value="hold">hold steady</option>
                <option value="down">cool down</option>
              </select>
            </label>
            <button onClick={doHarmonicSort} disabled={entries.length < 3} title="Keep the opener; order the rest for the smoothest key/tempo flow">
              ⇅ Harmonic sort
            </button>
            {undo && (
              <button
                onClick={() => {
                  void save(undo);
                  setUndo(null);
                }}
              >
                ↶ Undo sort
              </button>
            )}
            <button className="primary" onClick={push} disabled={pushing || entries.length === 0}>
              {pushing ? "Pushing…" : detail.spotifyPlaylistId ? "⇡ Update Spotify playlist" : "⇡ Push to Spotify"}
            </button>
            {detail.spotifyPlaylistId && (
              <a href={`https://open.spotify.com/playlist/${detail.spotifyPlaylistId}`} target="_blank" rel="noreferrer">
                Open in Spotify ↗
              </a>
            )}
            <button className="danger" onClick={removeSet}>
              Delete set
            </button>
          </div>
          {message && (
            <div className="notice" role="status">
              {message}
            </div>
          )}

          <div className="curves">
            <CurveChart title="Energy" values={entries.map((e) => e.track.energy)} labels={labels} domain={[1, 10]} />
            <CurveChart title="BPM" values={entries.map((e) => e.track.bpm)} labels={labels} domain={null} />
          </div>

          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={entries.map((e) => e.uid)} strategy={verticalListSortingStrategy}>
              <ol className="set-list">
                {entries.map((e, i) => (
                  <SetRow
                    key={e.uid}
                    entry={e}
                    index={i}
                    previous={entries[i - 1]?.track ?? null}
                    selected={selectedEntry?.uid === e.uid}
                    onSelect={() => setSelected(e.uid)}
                    onRemove={() => remove(e.uid)}
                  />
                ))}
              </ol>
            </SortableContext>
          </DndContext>
          {entries.length === 0 && <div className="empty">Empty set: add tracks from the library with +.</div>}

          {selectedEntry && (
            <div className="suggestions">
              <h3>
                Suggested after <em>{selectedEntry.track.name}</em>
              </h3>
              {suggestions.length === 0 ? (
                <div className="muted">Sync playlists and find BPM/key to get suggestions.</div>
              ) : (
                <ul>
                  {suggestions.map(({ track, transition: t }) => (
                    <li key={track.id}>
                      <button className="add" onClick={() => void insert({ tracks: [track], skipExisting: false })} title="Insert after the selected track">
                        +
                      </button>
                      <span className="sugg-title">
                        {track.name} <span className="muted">– {artistLine(track)}</span>
                      </span>
                      <KeyBadge code={track.key} />
                      <span className="num">{track.bpm != null ? Math.round(track.bpm) : "–"}</span>
                      <EnergyMeter value={track.energy} compact />
                      <TransitionInfo t={t} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function SetRow({
  entry,
  index,
  previous,
  selected,
  onSelect,
  onRemove,
}: {
  entry: Entry;
  index: number;
  previous: TrackView | null;
  selected: boolean;
  onSelect: () => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition: dndTransition, isDragging } = useSortable({ id: entry.uid });
  const t = entry.track;
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition: dndTransition }}
      className={`set-item ${selected ? "selected" : ""} ${isDragging ? "dragging" : ""}`}
    >
      {previous && <TransitionInfo t={transition(previous, t)} />}
      <div className="set-track" onClick={onSelect}>
        <span className="handle" {...attributes} {...listeners} aria-label={`Drag to reorder ${t.name}`}>
          ⠿
        </span>
        <span className="pos">{index + 1}</span>
        {t.imageUrl ? <img src={t.imageUrl} alt="" width={32} height={32} /> : <span className="img-ph" />}
        <span className="set-title">
          {t.name}
          <span className="muted"> – {artistLine(t)}</span>
        </span>
        <KeyBadge code={t.key} />
        <span className="num" title="BPM">
          {t.bpm != null ? t.bpm.toFixed(t.bpm % 1 ? 1 : 0) : "–"}
        </span>
        <EnergyMeter value={t.energy} compact />
        <button
          className="remove"
          onClick={(ev) => {
            ev.stopPropagation();
            onRemove();
          }}
          aria-label={`Remove ${t.name} from set`}
        >
          ×
        </button>
      </div>
    </li>
  );
}
