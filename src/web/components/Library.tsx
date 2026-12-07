import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { bpmInRange, formatDuration, keyRelation, splitCamelot, type MixAttrs } from "../../shared/music";
import type { LookupProgress, PlaylistView, StatusView, TrackView } from "../../shared/types";
import type { ListRequest, ListSummary } from "../addRequest";
import { api } from "../api";
import { usePlayer } from "../player";
import { endTrackDrag, startTrackDrag } from "../trackDrag";
import { useListSelection } from "../useListSelection";
import { saveManualField } from "../trackEdit";
import { artistLine, EditableCell, EnergyPicker, KeyBadge, SourceTag, sourcesTooltip } from "./bits";
import { AddButton } from "./AddMenu";
import { PlayButton, usePlayTrack } from "./PlayerBar";
import { TagCell } from "./Tags";

/**
 * The left half of the set builder: pick where tracks come from (one playlist,
 * your whole synced library, or a Spotify search), narrow them down with
 * DJ-oriented filters, fix BPM/key/energy in place, and add tracks to the set.
 */

type SortKey = "order" | "name" | "artist" | "bpm" | "key" | "energy";
const CAMELOT_CODES = Array.from({ length: 12 }, (_, i) => [`${i + 1}A`, `${i + 1}B`]).flat();

export function Library({
  status,
  version,
  bump,
  reference,
  inSet,
  lists,
  onAdd,
}: {
  status: StatusView;
  /** Increments whenever data changed somewhere; triggers a reload. */
  version: number;
  bump: () => void;
  /** The set track that "compatible with selected" filters compare against. */
  reference: (MixAttrs & { name: string }) | null;
  /** IDs of tracks already in the current set or its sublists (shown dimmed, optionally hidden). */
  inSet: Set<string>;
  /** The set and its sublists, for each row's "add to" menu (null: no set yet). */
  lists: ListSummary[] | null;
  onAdd: (request: ListRequest) => void;
}) {
  const [playlists, setPlaylists] = useState<PlaylistView[]>([]);
  const [source, setSource] = useState<string>("all");
  const [tracks, setTracks] = useState<TrackView[]>([]);
  const [searchQ, setSearchQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [lookup, setLookup] = useState<LookupProgress | null>(null);
  /** What the last lookup fetched: BPM/key/energy, or Discogs tags. */
  const [lookupWhat, setLookupWhat] = useState<"attrs" | "tags">("attrs");

  // Filters
  const [text, setText] = useState("");
  const [bpmMin, setBpmMin] = useState("");
  const [bpmMax, setBpmMax] = useState("");
  const [halfDouble, setHalfDouble] = useState(true);
  const [keyRef, setKeyRef] = useState<string>(""); // "" | "selected" | Camelot code
  const [includeBoosts, setIncludeBoosts] = useState(false);
  const [energyMin, setEnergyMin] = useState("");
  const [energyMax, setEnergyMax] = useState("");
  const [tagFilter, setTagFilter] = useState(""); // "" = any tag, otherwise one tag name
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [hideInSet, setHideInSet] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "order", dir: 1 });

  const playlist = playlists.find((p) => p.id === source);

  useEffect(() => {
    api<PlaylistView[]>("/api/playlists").then(setPlaylists).catch((e: Error) => setMessage(e.message));
  }, [version]);

  useEffect(() => {
    if (source === "search") return; // search results load on submit
    const url = source === "all" ? "/api/tracks" : `/api/tracks?playlist=${encodeURIComponent(source)}`;
    api<TrackView[]>(url).then(setTracks).catch((e: Error) => setMessage(e.message));
  }, [source, version]);

  /** Run an async action with a busy label and error reporting. */
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const refreshPlaylists = () =>
    run("Refreshing playlists…", async () => setPlaylists(await api<PlaylistView[]>("/api/playlists/refresh", { body: {} })));

  const syncPlaylist = (id: string) =>
    run("Syncing tracks from Spotify…", async () => {
      const { count } = await api<{ count: number }>(`/api/playlists/${encodeURIComponent(id)}/sync`, { body: {} });
      setMessage(`Synced ${count} tracks.`);
      bump();
    });

  const startLookup = async (retryMisses: boolean, what: "attrs" | "tags" = "attrs") => {
    setMessage(null);
    setLookupWhat(what);
    try {
      const scope = source === "search" ? { trackIds: tracks.map((t) => t.id) } : source === "all" ? {} : { playlistId: source };
      const body = { ...scope, retryMisses, what };
      setLookup(await api<LookupProgress>("/api/lookup", { body }));
      // Poll progress until the background job finishes, then reload the data.
      const timer = setInterval(async () => {
        const p = await api<LookupProgress>("/api/lookup/status");
        setLookup(p);
        if (!p.running) {
          clearInterval(timer);
          bump();
        }
      }, 1000);
    } catch (e) {
      setMessage((e as Error).message);
    }
  };

  const search = (e: React.FormEvent) => {
    e.preventDefault();
    void run("Searching Spotify…", async () => setTracks(await api<TrackView[]>(`/api/search?q=${encodeURIComponent(searchQ)}`)));
  };

  // Apply the filters and sort order. Runs in the browser: libraries of a few
  // thousand tracks filter instantly.
  const visible = useMemo(() => {
    const q = text.trim().toLowerCase();
    const ref = keyRef === "selected" ? reference?.key ?? null : keyRef || null;
    const minScore = includeBoosts ? 1 : 2.5;
    const eMin = energyMin ? Number(energyMin) : null;
    const eMax = energyMax ? Number(energyMax) : null;
    const list = tracks.filter((t) => {
      if (q && !`${t.name} ${t.artists.join(" ")} ${t.album} ${t.tags.map((x) => x.name).join(" ")}`.toLowerCase().includes(q))
        return false;
      if (tagFilter && !t.tags.some((x) => x.name.toLowerCase() === tagFilter.toLowerCase())) return false;
      if (!bpmInRange(t.bpm, bpmMin ? Number(bpmMin) : null, bpmMax ? Number(bpmMax) : null, halfDouble)) return false;
      if (ref && (keyRelation(ref, t.key)?.score ?? -1) < minScore) return false;
      if (eMin != null && (t.energy == null || t.energy < eMin)) return false;
      if (eMax != null && (t.energy == null || t.energy > eMax)) return false;
      if (onlyMissing && t.bpm != null && t.key != null) return false;
      if (hideInSet && inSet.has(t.id)) return false;
      return true;
    });
    if (sort.key === "order") return sort.dir === 1 ? list : [...list].reverse();
    const keyNum = (k: string | null) => {
      const c = splitCamelot(k);
      return c ? c.num * 2 + (c.letter === "B" ? 1 : 0) : null;
    };
    const val = (t: TrackView): string | number | null =>
      sort.key === "name" ? t.name.toLowerCase()
      : sort.key === "artist" ? artistLine(t).toLowerCase()
      : sort.key === "bpm" ? t.bpm
      : sort.key === "key" ? keyNum(t.key)
      : t.energy;
    return [...list].sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      if (va == null) return 1; // unknown values always sink to the bottom
      if (vb == null) return -1;
      return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir;
    });
  }, [tracks, text, tagFilter, bpmMin, bpmMax, halfDouble, keyRef, includeBoosts, energyMin, energyMax, onlyMissing, hideInSet, inSet, reference, sort]);

  /** Tags in the current list with how many tracks have each, most common first. */
  const tagCounts = useMemo(() => {
    const counts = new Map<string, { name: string; n: number }>();
    for (const t of tracks)
      for (const tag of t.tags) {
        const k = tag.name.toLowerCase();
        counts.set(k, { name: counts.get(k)?.name ?? tag.name, n: (counts.get(k)?.n ?? 0) + 1 });
      }
    return [...counts.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  }, [tracks]);
  const tagNames = useMemo(() => tagCounts.map((c) => c.name), [tagCounts]);

  const header = (key: SortKey, label: string, className = "") => (
    <th className={className}>
      <button
        className="th-button"
        onClick={() => setSort((s) => ({ key, dir: s.key === key ? (-s.dir as 1 | -1) : 1 }))}
        aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
      >
        {label}
        {sort.key === key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
      </button>
    </th>
  );

  // Multi-selection (click, Shift/Ctrl+click, keyboard): see useListSelection.
  const visibleIds = useMemo(() => visible.map((t) => t.id), [visible]);

  // The artist column may shrink to 2/3 of its natural width (the longest
  // artist line shown); longer lines then end in "…". Table columns can't be
  // given such a minimum in CSS directly, so we measure the longest line with
  // the table's font and hand it to the CSS as --artist-full (see .artist-sizer).
  const tableRef = useRef<HTMLTableElement>(null);
  const [tableFont, setTableFont] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!tableRef.current) return;
    const cs = getComputedStyle(tableRef.current);
    setTableFont(`${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`);
  }, []);
  const artistFull = useMemo(() => {
    const ctx = tableFont ? document.createElement("canvas").getContext("2d") : null;
    if (!ctx || !tableFont) return null;
    ctx.font = tableFont;
    let widest = 0;
    for (const t of visible) widest = Math.max(widest, ctx.measureText(artistLine(t)).width);
    return Math.ceil(widest) + 1;
  }, [visible, tableFont]);
  const sel = useListSelection(visibleIds, source);
  const playingId = usePlayer().now?.trackId;
  const playTrack = usePlayTrack();
  const selectedTracks = useMemo(() => {
    const byId = new Map(visible.map((t) => [t.id, t]));
    return sel.selectedInOrder.map((id) => byId.get(id)!);
  }, [sel.selectedInOrder, visible]);

  const addSelected = () => {
    if (selectedTracks.length) onAdd({ tracks: selectedTracks, skipExisting: true });
  };
  /** The whole playlist in its own order, ignoring filters and sorting. */
  const addWholePlaylist = () => {
    if (!playlist || !tracks.length) return;
    if (tracks.length > 100 && !confirm(`Add all ${tracks.length} tracks of "${playlist.name}" to the set?`)) return;
    onAdd({ tracks, skipExisting: true, setName: playlist.name });
  };

  const onTableKeyDown = (e: React.KeyboardEvent) => {
    // Keys typed into an inline BPM/key/energy editor belong to that editor.
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" && selectedTracks.length) {
      e.preventDefault();
      addSelected();
      return;
    }
    sel.onKeyDown(e);
  };

  const onRowClick = (e: React.MouseEvent, id: string) => {
    // Clicks on the + button or an editable cell do their own thing.
    if ((e.target as HTMLElement).closest("button, input, select, a")) return;
    sel.onItemClick(e, id);
  };

  /**
   * Drag rows into the set. Like Windows Explorer: dragging a selected row
   * carries the whole selection; dragging an unselected row selects it and
   * carries just that row.
   */
  const onRowDragStart = (e: React.DragEvent, t: TrackView) => {
    if (sel.selected.has(t.id)) startTrackDrag(e, selectedTracks);
    else {
      sel.selectOnly(t.id);
      startTrackDrag(e, [t]);
    }
  };

  const updateTrack = (updated: TrackView) => setTracks((ts) => ts.map((t) => (t.id === updated.id ? updated : t)));
  /** After a tag edit: update the row, and reload the set if the track is in it (its rows show tags too). */
  const updateTags = (updated: TrackView) => {
    updateTrack(updated);
    if (inSet.has(updated.id)) bump();
  };

  const missingCount = tracks.filter((t) => t.bpm == null || t.key == null).length;

  return (
    <section className="panel library">
      <div className="panel-head">
        <h2>Library</h2>
      </div>
      {/* Where tracks come from, and fetching. The dropdown takes the room the
          buttons leave and shrinks with the panel; buttons wrap only when it can't. */}
      <div className="source-row">
        <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Track source">
          <option value="all">All synced tracks</option>
          <option value="search">Search Spotify…</option>
          <optgroup label="Playlists">
            {playlists.map((p) => (
              <option key={p.id} value={p.id} disabled={!p.readable}>
                {p.name}
                {p.syncedCount != null ? ` (${p.analyzedCount}/${p.syncedCount} analysed)` : ` (${p.trackCount}, not synced)`}
                {!p.readable ? " – not readable" : ""}
              </option>
            ))}
          </optgroup>
        </select>
        <button onClick={refreshPlaylists} disabled={!!busy} title="Re-fetch your playlist list from Spotify">
          ↻ Playlists
        </button>
        {playlist && (
          <button onClick={() => syncPlaylist(playlist.id)} disabled={!!busy} title="Download this playlist's tracks">
            ⇣ Sync tracks
          </button>
        )}
        <button
          onClick={() => startLookup(false)}
          disabled={!!busy || lookup?.running || !tracks.length}
          title={`Fetch BPM/key/energy for tracks shown here from ReccoBeats${status.getSongBpmConfigured ? " then GetSongBPM" : ""}`}
        >
          ♫ Find BPM/key
        </button>
        <button
          onClick={() => startLookup(false, "tags")}
          disabled={!!busy || lookup?.running || !tracks.length || !status.discogsConfigured}
          title={
            status.discogsConfigured
              ? "Fetch genre/style tags for tracks shown here from Discogs (about one track a second)"
              : "Add Discogs credentials to .env to look up genre/style tags (see the README)"
          }
        >
          🏷 Find tags
        </button>
      </div>

      {source === "search" && (
        <form className="row gap search" onSubmit={search}>
          <input value={searchQ} onChange={(e) => setSearchQ(e.target.value)} placeholder="Artist, title… (Spotify returns max 10 results)" />
          <button type="submit" disabled={!searchQ.trim() || !!busy}>
            Search
          </button>
        </form>
      )}

      <div className="filters">
        <input className="grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="Filter by title, artist, album" />
        <label>
          BPM
          <input className="num" value={bpmMin} onChange={(e) => setBpmMin(e.target.value)} placeholder="min" inputMode="decimal" />
          –
          <input className="num" value={bpmMax} onChange={(e) => setBpmMax(e.target.value)} placeholder="max" inputMode="decimal" />
        </label>
        {reference?.bpm && (
          <button
            className="small"
            title="Set the BPM range to ±4% around the selected set track"
            onClick={() => {
              setBpmMin(String(Math.floor(reference.bpm! * 0.96)));
              setBpmMax(String(Math.ceil(reference.bpm! * 1.04)));
            }}
          >
            ±4% of selected
          </button>
        )}
        <label title="Count a 70 BPM track as matching 140 BPM, and vice versa">
          <input type="checkbox" checked={halfDouble} onChange={(e) => setHalfDouble(e.target.checked)} /> ½×/2×
        </label>
        <label>
          Mixes with
          <select value={keyRef} onChange={(e) => setKeyRef(e.target.value)}>
            <option value="">any key</option>
            <option value="selected" disabled={!reference?.key}>
              selected set track{reference?.key ? ` (${reference.key})` : ""}
            </option>
            {CAMELOT_CODES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        {keyRef && (
          <label title="Also allow +2 and +1-semitone 'energy boost' key changes and diagonal moves">
            <input type="checkbox" checked={includeBoosts} onChange={(e) => setIncludeBoosts(e.target.checked)} /> incl. boosts
          </label>
        )}
        <label>
          Energy
          <input className="num" value={energyMin} onChange={(e) => setEnergyMin(e.target.value)} placeholder="1" inputMode="numeric" />
          –
          <input className="num" value={energyMax} onChange={(e) => setEnergyMax(e.target.value)} placeholder="10" inputMode="numeric" />
        </label>
        {tagCounts.length > 0 && (
          <label>
            Tag
            <select value={tagFilter} onChange={(e) => setTagFilter(e.target.value)}>
              <option value="">any</option>
              {tagCounts.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} ({c.n})
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} /> missing data only
        </label>
        <label>
          <input type="checkbox" checked={hideInSet} onChange={(e) => setHideInSet(e.target.checked)} /> hide tracks in set or sublists
        </label>
      </div>

      {(busy || message || lookup) && (
        <div className="notice" role="status">
          {busy ?? message}
          {lookup && (lookup.running || lookup.error) && (
            <span>
              {" "}
              {lookup.phase}: {lookup.done}/{lookup.total}, found {lookup.found}
              {lookup.error && ` (error: ${lookup.error})`}
              <progress max={lookup.total || 1} value={lookup.done} />
            </span>
          )}
          {lookup && !lookup.running && !lookup.error && !busy && lookupWhat === "tags" && (
            <span>
              {" "}
              Tag lookup finished: found Discogs tags for {lookup.found} of {lookup.total} tracks.{" "}
              {lookup.found < lookup.total && (
                <>
                  Add tags by hand in the Tags column, or{" "}
                  <button className="link" onClick={() => startLookup(true, "tags")}>
                    retry previous misses
                  </button>
                  .
                </>
              )}
            </span>
          )}
          {lookup && !lookup.running && !lookup.error && !busy && lookupWhat === "attrs" && (
            <span>
              {" "}
              Lookup finished: found data for {lookup.found} tracks.{" "}
              {missingCount > 0 && (
                <>
                  {missingCount} still missing BPM or key: use Mix-mode screenshots, edit them by hand, or{" "}
                  <button className="link" onClick={() => startLookup(true)}>
                    retry previous misses
                  </button>
                  .
                </>
              )}
            </span>
          )}
        </div>
      )}

      {playlist && playlist.syncedCount == null && (
        <div className="empty">
          This playlist hasn't been synced yet. Press <strong>⇣ Sync tracks</strong> to download its track list.
        </div>
      )}
      {source === "all" && tracks.length === 0 && (
        <div className="empty">
          Your local library is empty. Pick a playlist from the menu above and press <strong>⇣ Sync tracks</strong>.
        </div>
      )}

      <div className="selection-bar" aria-live="polite">
        {selectedTracks.length > 0 ? (
          <>
            <strong>{selectedTracks.length} selected</strong>
            <button className="primary small" onClick={addSelected} title="Add the selected tracks to the set (Enter)">
              + Add {selectedTracks.length} to set
            </button>
            <button className="link" onClick={sel.clear}>
              Clear
            </button>
          </>
        ) : (
          <span className="muted">
            Click, Shift+click or Ctrl+click to select tracks · Ctrl+A selects all · Enter or drag adds them to the set
          </span>
        )}
        {playlist && playlist.syncedCount != null && tracks.length > 0 && (
          <button className="small push-right" onClick={addWholePlaylist} title="Add every track of this playlist, in playlist order">
            + Add whole playlist to set
          </button>
        )}
      </div>

      <div
        className="table-wrap"
        ref={sel.listRef}
        tabIndex={0}
        onKeyDown={onTableKeyDown}
        aria-label="Tracks. Use the arrow keys to move, Shift or Ctrl to select several, Enter to add to the set."
      >
        <table
          ref={tableRef}
          className="tracks"
          aria-multiselectable="true"
          style={artistFull ? ({ "--artist-full": `${artistFull}px` } as React.CSSProperties) : undefined}
        >
          <thead>
            <tr>
              <th aria-label="Add or play" />
              {header("name", "Title")}
              {header("artist", "Artist")}
              {header("bpm", "BPM", "num-col")}
              {header("key", "Key")}
              {header("energy", "Energy", "energy-col")}
              <th>Tags</th>
              <th className="num-col">Time</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((t, i) => (
              <tr
                key={t.id}
                id={`row-${t.id}`}
                className={[inSet.has(t.id) && "in-set", sel.selected.has(t.id) && "selected", sel.cursor === t.id && "cursor", playingId === t.id && "playing"]
                  .filter(Boolean)
                  .join(" ")}
                aria-selected={sel.selected.has(t.id)}
                draggable
                onDragStart={(e) => onRowDragStart(e, t)}
                onDragEnd={endTrackDrag}
                onMouseDown={sel.onItemMouseDown}
                onClick={(e) => onRowClick(e, t.id)}
                onDoubleClick={(e) => {
                  // Double-click plays, like ▶ (the list shown, from this row). + or Enter adds.
                  if (!(e.target as HTMLElement).closest("button, input")) playTrack(visibleIds, i);
                }}
              >
                <td className="row-actions">
                  <AddButton track={t} lists={lists} used={inSet.has(t.id)} onRequest={onAdd} />
                  {/* Plays the visible list from here, so ⏭ moves on to the next row. */}
                  <PlayButton trackIds={visibleIds} index={i} label={t.name} />
                </td>
                <td className="title-cell">
                  {t.name}
                  {t.conflict && (
                    <span className="conflict" title="Sources disagree on BPM or key: hover the values to compare">
                      ⚠
                    </span>
                  )}
                </td>
                <td className="muted artist-cell" title={artistLine(t)}>
                  {/* The sizer sets the column's width range; the text just fills it. */}
                  <span className="artist-sizer" aria-hidden>
                    <i />
                    {"\u200b"}
                    <i />
                  </span>
                  <span className="artist-text">{artistLine(t)}</span>
                </td>
                <td className="num-col">
                  <EditableCell
                    display={
                      <>
                        {t.bpm != null ? t.bpm.toFixed(t.bpm % 1 ? 1 : 0) : "–"} <SourceTag source={t.bpmSource} />
                      </>
                    }
                    initial={t.bySource.manual?.bpm?.toString() ?? ""}
                    placeholder="e.g. 124"
                    title={sourcesTooltip(t, "bpm")}
                    onSave={async (v) => updateTrack(await saveManualField(t, "bpm", v))}
                  />
                </td>
                <td>
                  <EditableCell
                    display={
                      <>
                        <KeyBadge code={t.key} /> <SourceTag source={t.keySource} />
                      </>
                    }
                    initial={t.bySource.manual?.key ?? ""}
                    placeholder="8A / Am"
                    title={sourcesTooltip(t, "key")}
                    onSave={async (v) => updateTrack(await saveManualField(t, "key", v))}
                  />
                </td>
                <td className="energy-col">
                  <EnergyPicker
                    value={t.energy}
                    manual={t.bySource.manual?.energy ?? null}
                    trackName={t.name}
                    sources={sourcesTooltip(t, "energy")}
                    onPick={async (level) =>
                      updateTrack(await saveManualField(t, "energy", level == null ? "" : String(level)))
                    }
                  />
                </td>
                <td className="tags-col">
                  <TagCell track={t} allTags={tagNames} onChange={updateTags} />
                </td>
                <td className="num-col muted">{formatDuration(t.durationMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="table-foot muted">
          {visible.length} of {tracks.length} tracks shown
        </div>
      </div>
    </section>
  );
}
