import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * A small floating panel attached to a button (the tag editor, the "add to"
 * menu). It is rendered into <body> so a scrolling table doesn't clip it,
 * placed under its button (or above it when there's no room below), and kept
 * inside the window.
 *
 * Closing: Esc, or pressing anywhere outside it (pressing its own button is
 * left to that button, which usually toggles it).
 *
 * Events are stopped at its edge. React passes events up through a portal to
 * the component that rendered it, so without this, clicking or typing in the
 * panel would also select, drag, play or add the library row underneath.
 */
export function Popover({
  anchor,
  onClose,
  className,
  role,
  label,
  children,
}: {
  anchor: HTMLElement | null;
  onClose: () => void;
  className: string;
  role: "dialog" | "menu";
  label: string;
  children: React.ReactNode;
}) {
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const box = useRef<HTMLDivElement>(null);
  // The latest onClose, so the listener below is added once, not on every render.
  const close = useRef(onClose);
  close.current = onClose;

  // Re-measured on every render: the content can change size (e.g. a tag added).
  useLayoutEffect(() => {
    if (!anchor || !box.current) return;
    const a = anchor.getBoundingClientRect();
    const b = box.current.getBoundingClientRect();
    const below = a.bottom + 4 + b.height < window.innerHeight;
    const next = {
      top: below ? a.bottom + 4 : Math.max(8, a.top - 4 - b.height),
      left: Math.min(Math.max(8, a.left), window.innerWidth - b.width - 8),
    };
    if (next.top !== pos.top || next.left !== pos.left) setPos(next);
  });

  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!box.current?.contains(target) && !anchor?.contains(target)) close.current();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [anchor]);

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return createPortal(
    <div
      ref={box}
      className={`popover ${className}`}
      role={role}
      aria-label={label}
      style={{ top: pos.top, left: pos.left }}
      onClick={stop}
      onDoubleClick={stop}
      onMouseDown={stop}
      onPointerDown={stop}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
