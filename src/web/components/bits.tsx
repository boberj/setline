import { useEffect, useRef, useState } from "react";
import { camelotToMusical, splitCamelot, type Transition } from "../../shared/music";
import type { AttrSource, TrackView } from "../../shared/types";

/**
 * Small presentational pieces shared by the library table, the set list and
 * the screenshot review.
 */

/**
 * A Camelot key shown as text with a coloured dot. The dot follows the usual
 * DJ-software convention of colouring the wheel's 12 positions around the hue
 * circle, so neighbouring (compatible) keys have neighbouring colours. The text
 * itself always carries the information, so colour is never the only cue.
 */
export function KeyBadge({ code }: { code: string | null }) {
  const c = splitCamelot(code);
  if (!c) return <span className="muted">–</span>;
  const hue = ((c.num - 1) * 30 + 200) % 360;
  return (
    <span className="key-badge" title={camelotToMusical(code) ?? ""}>
      <span className="key-dot" style={{ background: `hsl(${hue} 70% ${c.letter === "A" ? 55 : 68}%)` }} />
      {code}
    </span>
  );
}

const SOURCE_LABEL: Record<AttrSource, string> = {
  screenshot: "Mix-mode screenshot",
  manual: "your manual edit",
  reccobeats: "ReccoBeats",
  getsongbpm: "GetSongBPM",
};
const SOURCE_LETTER: Record<AttrSource, string> = { screenshot: "S", manual: "M", reccobeats: "R", getsongbpm: "G" };

/** A one-letter tag telling where a value came from (S/M/R/G), with a tooltip. */
export function SourceTag({ source }: { source: AttrSource | null }) {
  if (!source) return null;
  return (
    <span className={`src-tag src-${source}`} title={`From ${SOURCE_LABEL[source]}`}>
      {SOURCE_LETTER[source]}
    </span>
  );
}

/** Tooltip text listing every source's value for one field, in priority order. */
export function sourcesTooltip(track: TrackView, field: "bpm" | "key" | "energy"): string {
  const lines = (["screenshot", "manual", "reccobeats", "getsongbpm"] as const)
    .filter((s) => track.bySource[s]?.[field] != null)
    .map((s) => `${SOURCE_LABEL[s]}: ${track.bySource[s]![field]}`);
  if (!lines.length) return "No value yet. Click to enter one.";
  return `${lines.join("\n")}\n(top line wins; click to edit your manual value)`;
}

/**
 * Transition verdict between two neighbouring tracks: a status colour, but
 * always with an icon and a text label so it reads without colour too.
 */
export function TransitionInfo({ t }: { t: Transition }) {
  const icon = { good: "✓", ok: "~", bad: "✕", unknown: "?" }[t.verdict];
  const parts = [
    t.key?.label ?? "key ?",
    t.bpm ? `${t.bpm.label} tempo` : "BPM ?",
    t.energyDelta != null ? `energy ${t.energyDelta > 0 ? "+" : ""}${t.energyDelta}` : null,
  ].filter(Boolean);
  return (
    <div className={`transition verdict-${t.verdict}`}>
      <span className="verdict-icon" aria-hidden>
        {icon}
      </span>
      <span className="verdict-word">{{ good: "Smooth", ok: "Workable", bad: "Rough", unknown: "Unknown" }[t.verdict]}</span>
      <span className="muted"> · {parts.join(" · ")}</span>
    </div>
  );
}

/**
 * A table cell you can click to edit in place. Enter saves, Escape cancels,
 * an empty value clears your manual override (falling back to other sources).
 */
export function EditableCell({
  display,
  initial,
  title,
  placeholder,
  onSave,
}: {
  display: React.ReactNode;
  initial: string;
  title?: string;
  placeholder?: string;
  onSave: (value: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) ref.current?.select();
  }, [editing]);

  if (!editing) {
    return (
      <button
        className="cell-button"
        title={title}
        onClick={() => {
          setValue(initial);
          setError(null);
          setEditing(true);
        }}
      >
        {display}
      </button>
    );
  }
  const save = async () => {
    try {
      await onSave(value.trim());
      setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <span className="cell-edit">
      <input
        ref={ref}
        value={value}
        placeholder={placeholder}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void save();
          if (e.key === "Escape") setEditing(false);
        }}
        onBlur={() => setEditing(false)}
        aria-invalid={Boolean(error)}
        title={error ?? undefined}
      />
      {error && <span className="cell-error">{error}</span>}
    </span>
  );
}

export function artistLine(t: TrackView): string {
  return t.artists.join(", ");
}
