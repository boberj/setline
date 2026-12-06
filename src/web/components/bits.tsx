import { useEffect, useRef, useState } from "react";
import { camelotToMusical, splitCamelot, type Transition } from "../../shared/music";
import { SOURCE_PRIORITY, type AttrSource, type TrackView } from "../../shared/types";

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
  beatport: "Beatport",
  reccobeats: "ReccoBeats",
  getsongbpm: "GetSongBPM",
};
const SOURCE_LETTER: Record<AttrSource, string> = { screenshot: "S", manual: "M", beatport: "B", reccobeats: "R", getsongbpm: "G" };

/** A one-letter tag telling where a value came from (S/M/B/R/G), with a tooltip. */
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
  const lines = SOURCE_PRIORITY
    .filter((s) => track.bySource[s]?.[field] != null)
    .map((s) => `${SOURCE_LABEL[s]}: ${track.bySource[s]![field]}`);
  if (!lines.length) return "No value yet. Click to enter one.";
  return `${lines.join("\n")}\n(top line wins; click to edit your manual value)`;
}

/**
 * Transition verdict between two neighbouring tracks: a status colour, but
 * always with an icon and a text label so it reads without colour too.
 */
/** The verdict line between two set tracks. `children` (e.g. a preview button) go at the end. */
export function TransitionInfo({ t, children }: { t: Transition; children?: React.ReactNode }) {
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
      {children}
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

/** Energy bands: the bar's colour says roughly how hot a track is at a glance. */
export function energyBand(level: number): "low" | "mid" | "high" | "peak" {
  return level >= 9 ? "peak" : level >= 7 ? "high" : level >= 4 ? "mid" : "low";
}

/**
 * Energy (1–10) drawn as a 10-segment level meter, like the LED meters on a
 * DJ mixer. Used in the set, sublist and suggestion rows, which show no number
 * (it was clutter there); the exact value is in the tooltip and is read out
 * by screen readers. The library's editable meter (EnergyPicker) keeps its number.
 *
 * - **Length** (how many segments are lit) is the main signal: bars line up in
 *   a column, so scanning down the list compares them instantly.
 * - **Colour** repeats it coarsely, so peak tracks pop out even when you're
 *   not counting: one orange hue in four brightness steps
 *   (low 1–3, mid 4–6, high 7–8, peak 9–10), checked for contrast and
 *   distinctness on the dark background.
 * - Unlit segments stay faintly visible, so the full 1–10 scale is always
 *   there to compare against; unknown energy shows an empty meter.
 */
export function EnergyMeter({ value, compact = false }: { value: number | null; compact?: boolean }) {
  const level = value == null ? 0 : Math.min(10, Math.max(0, Math.round(value)));
  const band = energyBand(level);
  const label = value == null ? "Energy unknown" : `Energy ${level} of 10 (${band})`;
  return (
    <span
      className={`energy energy-${value == null ? "none" : band}${compact ? " compact" : ""}`}
      role="meter"
      aria-label={label}
      aria-valuemin={1}
      aria-valuemax={10}
      aria-valuenow={value == null ? undefined : level}
      title={label}
    >
      <span className="energy-cells" aria-hidden>
        {Array.from({ length: 10 }, (_, i) => (
          <span key={i} className={i < level ? "on" : undefined} />
        ))}
      </span>
    </span>
  );
}

/** A one-line key explaining the energy colours, for the footer. */
export function EnergyLegend() {
  const bands = [
    ["low", "1–3 low"],
    ["mid", "4–6 mid"],
    ["high", "7–8 high"],
    ["peak", "9–10 peak"],
  ] as const;
  return (
    <span className="energy-legend">
      Energy:
      {bands.map(([band, text]) => (
        <span key={band} className={`energy-${band}`}>
          <span className="swatch" aria-hidden /> {text}
        </span>
      ))}
    </span>
  );
}

/**
 * The energy meter as an input, for the library table. Hovering lights the
 * bars up to the one under the pointer (in that level's colour) and shows its
 * number; clicking sets it as your manual energy. Clicking your own value
 * again clears it, so the value falls back to ReccoBeats/GetSongBPM.
 *
 * Keyboard (when focused with Tab): ←/→ or ↓/↑ step, 1–9 and 0 (= 10) jump,
 * Delete clears your value.
 */
export function EnergyPicker({
  value,
  manual,
  trackName,
  sources,
  onPick,
}: {
  /** The energy shown (from whichever source wins). */
  value: number | null;
  /** Your manual energy, if you set one. */
  manual: number | null;
  trackName: string;
  /** Per-source values, for the tooltip. */
  sources: string;
  /** Save a level, or null to clear the manual value. */
  onPick: (level: number | null) => Promise<void>;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const current = value == null ? null : Math.min(10, Math.max(1, Math.round(value)));
  const shown = hover ?? current;

  const save = async (level: number | null) => {
    if (saving) return;
    setSaving(true);
    try {
      await onPick(level);
    } catch (e) {
      alert(`Couldn't save the energy: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };
  // Clicking the level you already set yourself means "undo my value".
  const choose = (level: number) => void save(manual === level ? null : level);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const base = current ?? 5;
    let level: number | null | undefined;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") level = Math.min(10, base + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") level = Math.max(1, base - 1);
    else if (e.key === "Home") level = 1;
    else if (e.key === "End") level = 10;
    else if (/^[0-9]$/.test(e.key)) level = e.key === "0" ? 10 : Number(e.key);
    else if (e.key === "Delete" || e.key === "Backspace") level = null;
    if (level === undefined) return;
    e.preventDefault();
    e.stopPropagation(); // the table's own arrow-key selection shouldn't react too
    void save(level);
  };

  const label = current == null ? "unknown" : `${current} of 10`;
  return (
    <span
      className={`energy energy-pick energy-${shown == null ? "none" : energyBand(shown)}${hover != null ? " hovering" : ""}${saving ? " saving" : ""}`}
      role="slider"
      tabIndex={0}
      aria-label={`Energy of ${trackName}`}
      aria-valuemin={1}
      aria-valuemax={10}
      aria-valuenow={current ?? undefined}
      aria-valuetext={label}
      title={`${sources ? sources + "\n" : ""}Click a bar to set the energy${manual != null ? "; click your value again to clear it" : ""}.`}
      onMouseLeave={() => setHover(null)}
      // Pressing the mouse here would otherwise start dragging the whole row
      // (library rows are draggable into the set), and the click would change
      // the row selection.
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      <span className="energy-cells">
        {Array.from({ length: 10 }, (_, i) => (
          // Each bar sits in a taller, gap-free hit area so it's easy to target.
          <span key={i} className="hit" onMouseEnter={() => setHover(i + 1)} onClick={() => choose(i + 1)}>
            <span className={shown != null && i < shown ? "on" : undefined} />
          </span>
        ))}
      </span>
      <span className="energy-num">{shown ?? "–"}</span>
    </span>
  );
}
