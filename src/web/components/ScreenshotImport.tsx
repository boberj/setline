import { useEffect, useState } from "react";
import { parseKey } from "../../shared/music";
import type { PlaylistView, ScreenshotRow, StatusView, TrackView } from "../../shared/types";
import { api } from "../api";
import { artistLine, KeyBadge } from "./bits";

/**
 * Import BPM and key from screenshots of Spotify's Mix mode.
 *
 * Flow: pick the playlist you screenshotted → drop, choose or paste the
 * screenshots → Claude reads them → you review every row (fix values, change
 * the matched track, untick rows to skip) → Save. Saved values have the highest
 * priority, above manual edits and the online lookups.
 */

interface Shot {
  name: string;
  /** data: URL, used for the preview thumbnail. */
  preview: string;
  mediaType: "image/jpeg";
  data: string;
}

/** Review state for one extracted row. */
interface ReviewRow extends ScreenshotRow {
  include: boolean;
  bpmText: string;
  keyText: string;
}

/**
 * Shrink a screenshot before upload. Retina screenshots can be 5000+ pixels
 * wide and several MB, but text stays readable at ~2400px, and smaller images
 * are cheaper and faster for Claude to read.
 */
async function prepareImage(file: Blob, name: string): Promise<Shot> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL("image/jpeg", 0.9);
  return { name, preview: url, mediaType: "image/jpeg", data: url.slice(url.indexOf(",") + 1) };
}

const BATCH = 5; // screenshots per request to Claude

export function ScreenshotImport({ status, bump }: { status: StatusView; bump: () => void }) {
  const [playlists, setPlaylists] = useState<PlaylistView[]>([]);
  const [playlistId, setPlaylistId] = useState("");
  const [candidates, setCandidates] = useState<TrackView[]>([]);
  const [shots, setShots] = useState<Shot[]>([]);
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    api<PlaylistView[]>("/api/playlists").then((ps) => setPlaylists(ps.filter((p) => p.syncedCount != null)));
  }, []);

  useEffect(() => {
    if (!playlistId) return setCandidates([]);
    api<TrackView[]>(`/api/tracks?playlist=${encodeURIComponent(playlistId)}`).then(setCandidates);
  }, [playlistId]);

  const addFiles = async (files: Iterable<File>) => {
    const images = [...files].filter((f) => f.type.startsWith("image/"));
    const prepared = await Promise.all(images.map((f) => prepareImage(f, f.name || "pasted image")));
    setShots((s) => [...s, ...prepared]);
  };

  // Paste screenshots straight from the clipboard (Cmd/Ctrl+V anywhere on the page).
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length) void addFiles(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  const extract = async () => {
    setMessage(null);
    const all: ScreenshotRow[] = [];
    try {
      for (let i = 0; i < shots.length; i += BATCH) {
        setBusy(`Reading screenshots ${i + 1}–${Math.min(i + BATCH, shots.length)} of ${shots.length}…`);
        const batch = shots.slice(i, i + BATCH);
        const result = await api<ScreenshotRow[]>("/api/screenshots/extract", {
          body: { playlistId: playlistId || null, images: batch.map(({ mediaType, data }) => ({ mediaType, data })) },
        });
        all.push(...result);
      }
      // Overlapping screenshots can yield the same track in two batches: keep the first.
      const seen = new Set<string>();
      const unique = all.filter((r) => !r.trackId || (!seen.has(r.trackId) && seen.add(r.trackId)));
      setRows(
        unique.map((r) => ({
          ...r,
          include: Boolean(r.trackId && (r.bpm != null || r.key != null)),
          bpmText: r.bpm?.toString() ?? "",
          keyText: r.key ?? r.keyRaw ?? "",
        })),
      );
      if (!unique.length) setMessage("No BPM or key values were found in these screenshots.");
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const update = (i: number, patch: Partial<ReviewRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const chosen = rows.filter((r) => r.include && r.trackId);
  const invalid = chosen.filter((r) => (r.keyText && !parseKey(r.keyText)) || (r.bpmText && !(Number(r.bpmText) > 0)));

  const apply = async () => {
    setBusy("Saving…");
    try {
      const { saved } = await api<{ saved: number }>("/api/screenshots/apply", {
        body: {
          rows: chosen.map((r) => ({ trackId: r.trackId!, bpm: r.bpmText ? Number(r.bpmText) : null, key: r.keyText || null })),
        },
      });
      setMessage(`Saved BPM/key for ${saved} tracks.`);
      setRows([]);
      setShots([]);
      bump();
      setCandidates(await api<TrackView[]>(`/api/tracks?playlist=${encodeURIComponent(playlistId)}`));
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const byId = new Map(candidates.map((t) => [t.id, t]));

  return (
    <section className="panel screenshot-import">
      <h2>Import BPM & key from Spotify Mix-mode screenshots</h2>
      {!status.claudeConfigured && (
        <div className="notice warn">
          Reading screenshots uses Claude. Add <code>ANTHROPIC_API_KEY</code> to <code>.env</code> (or run{" "}
          <code>ant auth login</code> once) and restart the server.
        </div>
      )}
      <ol className="steps">
        <li>
          In Spotify, open a playlist <em>you own</em>, switch on <strong>Mix</strong>, and open the transition editor so BPM and key
          are visible for each track. Take screenshots while scrolling through the list (overlap is fine).
        </li>
        <li>
          Choose the same playlist here (sync it in the Set builder first if it isn't listed):{" "}
          <select value={playlistId} onChange={(e) => setPlaylistId(e.target.value)}>
            <option value="">– playlist –</option>
            {playlists.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.syncedCount} tracks)
              </option>
            ))}
          </select>
        </li>
        <li>Drop, choose or paste (Ctrl/Cmd+V) the screenshots, then press Read.</li>
      </ol>

      <label
        className={`dropzone ${dragOver ? "over" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          void addFiles(e.dataTransfer.files);
        }}
      >
        <input type="file" accept="image/*" multiple hidden onChange={(e) => e.target.files && void addFiles(e.target.files)} />
        Drop screenshots here, click to choose files, or paste from the clipboard.
      </label>

      {shots.length > 0 && (
        <div className="thumbs">
          {shots.map((s, i) => (
            <figure key={i}>
              <img src={s.preview} alt={s.name} />
              <button className="remove" onClick={() => setShots((ss) => ss.filter((_, j) => j !== i))} aria-label="Remove screenshot">
                ×
              </button>
            </figure>
          ))}
        </div>
      )}

      <div className="row gap">
        <button className="primary" onClick={extract} disabled={!shots.length || !playlistId || !!busy}>
          Read {shots.length || ""} screenshot{shots.length === 1 ? "" : "s"}
        </button>
        {shots.length > 0 && (
          <button onClick={() => setShots([])} disabled={!!busy}>
            Clear
          </button>
        )}
        <span className="muted">Each screenshot costs roughly one or two US cents in Claude API usage.</span>
      </div>
      {(busy || message) && (
        <div className="notice" role="status">
          {busy ?? message}
        </div>
      )}

      {rows.length > 0 && (
        <>
          <h3>Review: untick anything that looks wrong, fix values, then save</h3>
          <div className="table-wrap">
            <table className="tracks review">
              <thead>
                <tr>
                  <th>Use</th>
                  <th>Read from screenshot</th>
                  <th>BPM</th>
                  <th>Key</th>
                  <th>Matched track</th>
                  <th>Currently</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const current = r.trackId ? byId.get(r.trackId) : undefined;
                  const keyOk = !r.keyText || parseKey(r.keyText);
                  return (
                    <tr key={i} className={r.include ? "" : "excluded"}>
                      <td>
                        <input
                          type="checkbox"
                          checked={r.include}
                          disabled={!r.trackId}
                          onChange={(e) => update(i, { include: e.target.checked })}
                          aria-label="Use this row"
                        />
                      </td>
                      <td>
                        {r.title}
                        <div className="muted">
                          {r.artist}
                          {r.keyRaw && r.keyRaw !== r.key && ` · key shown as "${r.keyRaw}"`}
                        </div>
                      </td>
                      <td>
                        <input className="num" value={r.bpmText} onChange={(e) => update(i, { bpmText: e.target.value })} />
                      </td>
                      <td>
                        <input
                          className="num"
                          value={r.keyText}
                          onChange={(e) => update(i, { keyText: e.target.value })}
                          aria-invalid={!keyOk}
                          title={keyOk ? "" : "Unrecognised key: use e.g. 8A, Am or F# minor"}
                        />
                      </td>
                      <td>
                        <select
                          value={r.trackId ?? ""}
                          onChange={(e) => update(i, { trackId: e.target.value || null, include: Boolean(e.target.value) })}
                        >
                          <option value="">– no match (skip) –</option>
                          {candidates.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name} – {artistLine(t)}
                            </option>
                          ))}
                        </select>
                        <div className="muted small">{r.matchNote}</div>
                      </td>
                      <td>
                        {current ? (
                          <>
                            {current.bpm ?? "–"} BPM · <KeyBadge code={current.key} />
                          </>
                        ) : (
                          "–"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="row gap">
            <button className="primary" onClick={apply} disabled={!chosen.length || invalid.length > 0 || !!busy}>
              Save {chosen.length} rows
            </button>
            {invalid.length > 0 && <span className="cell-error">{invalid.length} rows have an unreadable BPM or key.</span>}
          </div>
        </>
      )}
    </section>
  );
}
