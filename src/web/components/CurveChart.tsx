import { useEffect, useRef, useState } from "react";

/**
 * A small single-series line chart for the set's energy or BPM over its
 * running order. Energy and BPM are drawn as two separate charts (not one
 * chart with two y-axes) because their scales are unrelated.
 *
 * Design choices: 2px line, 8px markers with a surface-coloured ring, three
 * faint gridlines, gaps where a track has no value, and a hover crosshair with
 * a tooltip naming the track. The set list below the charts doubles as the
 * table view of the same numbers.
 */
export function CurveChart({
  title,
  values,
  labels,
  domain,
  format = (v) => String(v),
}: {
  title: string;
  values: (number | null)[];
  labels: string[];
  /** Fixed y-range, or null to fit the data with a little padding. */
  domain: [number, number] | null;
  format?: (v: number) => string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(300);
  const [hover, setHover] = useState<number | null>(null);

  // Follow the container's width so the chart fills the panel at any size.
  useEffect(() => {
    if (!wrapRef.current) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(120, entry!.contentRect.width)));
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  const height = 96;
  const pad = { top: 8, right: 10, bottom: 8, left: 34 };
  const known = values.filter((v): v is number => v != null);
  let [lo, hi] = domain ?? [Math.min(...known), Math.max(...known)];
  if (!domain) {
    const span = Math.max(4, hi - lo);
    lo = Math.floor(lo - span * 0.15);
    hi = Math.ceil(hi + span * 0.15);
  }
  const n = values.length;
  const x = (i: number) => pad.left + (n <= 1 ? (width - pad.left - pad.right) / 2 : (i / (n - 1)) * (width - pad.left - pad.right));
  const y = (v: number) => pad.top + (1 - (v - lo) / (hi - lo || 1)) * (height - pad.top - pad.bottom);

  // Break the line where a value is missing instead of drawing through the gap.
  const segments: string[] = [];
  let current = "";
  values.forEach((v, i) => {
    if (v == null) {
      if (current) segments.push(current);
      current = "";
    } else current += `${current ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
  });
  if (current) segments.push(current);

  const grid = [lo, (lo + hi) / 2, hi];

  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    if (n === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left + pad.left;
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    setHover(best);
  };

  return (
    <figure className="curve" ref={wrapRef}>
      <figcaption>{title}</figcaption>
      {known.length === 0 ? (
        <div className="curve-empty muted">No {title.toLowerCase()} data yet for this set.</div>
      ) : (
        <div className="curve-plot">
          <svg width={width} height={height} role="img" aria-label={`${title} across the set`}>
            {grid.map((g) => (
              <g key={g}>
                <line className="grid" x1={pad.left} x2={width - pad.right} y1={y(g)} y2={y(g)} />
                <text className="axis" x={pad.left - 6} y={y(g)} dy="0.32em" textAnchor="end">
                  {format(Math.round(g))}
                </text>
              </g>
            ))}
            {segments.map((d, i) => (
              <path key={i} className="series-line" d={d} />
            ))}
            {hover != null && <line className="crosshair" x1={x(hover)} x2={x(hover)} y1={pad.top} y2={height - pad.bottom} />}
            {values.map((v, i) =>
              v == null ? null : <circle key={i} className={`series-dot ${hover === i ? "active" : ""}`} cx={x(i)} cy={y(v)} r={4} />,
            )}
            {/* Invisible hit area: bigger than the marks, so hovering is easy. */}
            <rect
              x={pad.left}
              y={0}
              width={width - pad.left - pad.right}
              height={height}
              fill="transparent"
              onMouseMove={onMove}
              onMouseLeave={() => setHover(null)}
            />
          </svg>
          {hover != null && (
            <div
              className="tooltip"
              style={{ left: Math.min(Math.max(x(hover), 80), width - 80), top: 0 }}
            >
              <strong>#{hover + 1}</strong> {labels[hover]}
              <div>
                {title}: {values[hover] != null ? format(values[hover]!) : "unknown"}
              </div>
            </div>
          )}
        </div>
      )}
    </figure>
  );
}
