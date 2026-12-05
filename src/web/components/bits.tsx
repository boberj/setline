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
 * DJ mixer, with the number beside it.
 *
 * - **Length** (how many segments are lit) is the main signal: bars line up in
 *   a column, so scanning down the list compares them instantly.
 * - **Colour** repeats it coarsely, so peak tracks pop out even when you're
 *   not counting: one orange hue in four brightness steps
 *   (low 1–3, mid 4–6, high 7–8, peak 9–10), checked for contrast and
 *   distinctness on the dark background.
 * - Unlit segments stay faintly visible, so the full 1–10 scale is always
 *   there to compare against; unknown energy shows an empty meter and "–".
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
      <span className="energy-num">{value == null ? "–" : level}</span>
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
