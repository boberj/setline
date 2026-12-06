import { useEffect, useRef, useState } from "react";
import type { TagView, TrackView } from "../../shared/types";
import { api } from "../api";
import { Popover } from "./Popover";

/**
 * Genre/style tags: looked up from Discogs (styles) or Beatport (genre and
 * sub-genre), shown as outlined chips, and your own (filled). In the library
 * the Tags cell opens an editor where you can add your own tags and delete
 * any, looked-up ones included. A deleted looked-up tag stays deleted when
 * tags are looked up again, and can be restored.
 */

const chipTitle = (tag: TagView, t?: TrackView) => {
  if (tag.source === "manual") return "Added by you";
  const match = tag.source === "beatport" ? t?.beatportMatch : t?.tagMatch;
  return `From ${tag.source === "beatport" ? "Beatport" : "Discogs"}${match ? `: ${match.title}` : ""}`;
};

/** Read-only chips; shows the first `max` and "+N" for the rest. */
export function TagChips({ track, max = 3 }: { track: TrackView; max?: number }) {
  // Always render the span: set and sublist rows are grids, and a missing cell would shift the columns.
  if (!track.tags.length) return <span className="tag-chips" />;
  const shown = track.tags.slice(0, max);
  const more = track.tags.length - shown.length;
  return (
    <span className="tag-chips" title={track.tags.map((t) => t.name).join(", ")}>
      {shown.map((tag) => (
        <span key={tag.name} className={`tag tag-${tag.source}`}>
          {tag.name}
        </span>
      ))}
      {more > 0 && <span className="tag-more">+{more}</span>}
    </span>
  );
}

type TagEdit = { add?: string[]; remove?: string[]; restore?: boolean };
const saveTags = (trackId: string, edit: TagEdit) => api<TrackView>(`/api/tracks/${trackId}/tags`, { method: "PUT", body: edit });

/** The library's Tags cell: chips, and a click opens the editor. */
export function TagCell({
  track,
  allTags,
  onChange,
}: {
  track: TrackView;
  /** Every tag name in view, offered as suggestions while typing. */
  allTags: string[];
  onChange: (updated: TrackView) => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        className="tag-cell"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Tags of ${track.name}: ${track.tags.map((t) => t.name).join(", ") || "none"}. Edit`}
        title="Edit tags"
      >
        {track.tags.length ? <TagChips track={track} max={2} /> : <span className="tag-add-hint">+ tag</span>}
      </button>
      {open && (
        <TagEditor
          track={track}
          allTags={allTags}
          anchor={button.current}
          onChange={onChange}
          onClose={() => {
            setOpen(false);
            button.current?.focus();
          }}
        />
      )}
    </>
  );
}

/** The editor, in a Popover under the Tags cell. */
function TagEditor({
  track,
  allTags,
  anchor,
  onChange,
  onClose,
}: {
  track: TrackView;
  allTags: string[];
  anchor: HTMLElement | null;
  onChange: (updated: TrackView) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  const apply = async (edit: TagEdit) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await saveTags(track.id, edit));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      // A deleted chip took its button (and the focus) with it.
      input.current?.focus();
    }
  };

  /** Add typed tags; commas separate several ("deep house, vocal"). */
  const addFrom = (value: string) => {
    const add = value
      .split(",")
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    setText("");
    if (add.length) void apply({ add });
  };

  const lookedUp = track.tags.filter((t) => t.source !== "manual");
  const have = new Set(track.tags.map((t) => t.name.toLowerCase()));
  const suggestions = allTags.filter((t) => !have.has(t.toLowerCase()));

  return (
    <Popover anchor={anchor} onClose={onClose} className="tag-editor" role="dialog" label={`Tags of ${track.name}`}>
      <div className="tag-editor-head">
        <strong>Tags</strong>
        <span className="muted"> · {track.name}</span>
      </div>

      <div className="tag-editor-chips">
        {track.tags.map((tag) => (
          <span key={tag.name} className={`tag tag-${tag.source}`} title={chipTitle(tag, track)}>
            {tag.name}
            <button
              className="tag-x"
              disabled={busy}
              onClick={() => apply({ remove: [tag.name] })}
              aria-label={`Delete tag ${tag.name}`}
            >
              ×
            </button>
          </span>
        ))}
        {!track.tags.length && <span className="muted">No tags yet.</span>}
      </div>

      <form
        className="row gap"
        onSubmit={(e) => {
          e.preventDefault();
          addFrom(text);
        }}
      >
        <input
          ref={input}
          className="grow"
          value={text}
          // Typing (or pasting) a comma adds what's before it straight away.
          onChange={(e) => (e.target.value.includes(",") ? addFrom(e.target.value) : setText(e.target.value))}
          placeholder="Add your own tag…"
          aria-label="Add your own tag"
          list={`tag-suggestions-${track.id}`}
          maxLength={40}
        />
        <datalist id={`tag-suggestions-${track.id}`}>
          {suggestions.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
        <button type="submit" className="small" disabled={busy || !text.trim()}>
          Add
        </button>
      </form>

      {error && <div className="error-text">{error}</div>}

      <div className="tag-editor-foot muted">
        {lookedUp.length > 1 && (
          <div>
            <button className="link" disabled={busy} onClick={() => apply({ remove: lookedUp.map((t) => t.name) })}>
              Delete all {lookedUp.length} looked-up tags
            </button>
          </div>
        )}
        {track.hiddenTags.length > 0 && (
          <div>
            Deleted looked-up tags: {track.hiddenTags.join(", ")} ·{" "}
            <button className="link" disabled={busy} onClick={() => apply({ restore: true })}>
              Restore
            </button>
          </div>
        )}
        {track.tagMatch && (
          <div>
            Discogs match:{" "}
            <a href={track.tagMatch.url} target="_blank" rel="noreferrer">
              {track.tagMatch.title}
              {track.tagMatch.year ? ` (${track.tagMatch.year})` : ""}
            </a>
          </div>
        )}
        {track.beatportMatch && (
          <div>
            Beatport match:{" "}
            <a href={track.beatportMatch.url} target="_blank" rel="noreferrer">
              {track.beatportMatch.title}
              {track.beatportMatch.year ? ` (${track.beatportMatch.year})` : ""}
            </a>
          </div>
        )}
        <div className="tag-legend">
          <span className="tag tag-discogs">Discogs</span> <span className="tag tag-beatport">Beatport</span>{" "}
          <span className="tag tag-manual">yours</span>
          <button className="small push-right" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Popover>
  );
}
