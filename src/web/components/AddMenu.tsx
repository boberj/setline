import { useEffect, useRef, useState } from "react";
import type { TrackView } from "../../shared/types";
import { NEW_SUBLIST, type ListRequest, type ListSummary } from "../addRequest";
import { Popover } from "./Popover";

/**
 * The library's add button, like Spotify's "+": it opens a menu of places the
 * track can go (the set, each sublist, a new sublist). Lists that already
 * hold the track are ticked, and clicking a ticked list takes the track out of
 * it again. Each click applies at once and the menu stays open, so you can
 * tick several; Esc, Done or a click elsewhere closes it.
 *
 * The button itself turns into a ✓ once the track is used anywhere.
 */
export function AddButton({
  track,
  lists,
  used,
  onRequest,
}: {
  track: TrackView;
  /** The set and its sublists; null when there's no set yet. */
  lists: ListSummary[] | null;
  used: boolean;
  onRequest: (r: ListRequest) => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        className={`add ${used ? "used" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={used ? "In the set or a sublist: change where" : "Add to the set or a sublist"}
        aria-label={`Add ${track.name} to…`}
        onClick={() => setOpen((o) => !o)}
      >
        {used ? "✓" : "+"}
      </button>
      {open && (
        <AddMenu
          track={track}
          lists={lists}
          anchor={button.current}
          onRequest={onRequest}
          onClose={(refocus) => {
            setOpen(false);
            if (refocus) button.current?.focus();
          }}
        />
      )}
    </>
  );
}

function AddMenu({
  track,
  lists,
  anchor,
  onRequest,
  onClose,
}: {
  track: TrackView;
  lists: ListSummary[] | null;
  anchor: HTMLElement | null;
  onRequest: (r: ListRequest) => void;
  /** refocus: put the focus back on the + button (not when a new list's name field takes it). */
  onClose: (refocus: boolean) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const items = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>("[role^=menuitem]:not(:disabled)") ?? [])];
  useEffect(() => items()[0]?.focus(), []);

  const [set, ...sublists] = lists ?? [];
  const toggle = (list: ListSummary) =>
    onRequest(
      list.trackIds.has(track.id)
        ? { remove: track.id, from: list.key }
        : { tracks: [track], skipExisting: false, to: list.key },
    );

  /** Arrow keys move between the items, as in any menu. */
  const onKeyDown = (e: React.KeyboardEvent) => {
    const all = items();
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    const go = (n: number) => {
      e.preventDefault();
      all[(n + all.length) % all.length]?.focus();
    };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(all.length - 1);
  };

  const item = (list: ListSummary, label: React.ReactNode) => {
    const has = list.trackIds.has(track.id);
    return (
      <button
        key={list.key}
        role="menuitemcheckbox"
        aria-checked={has}
        className={`add-item ${has ? "checked" : ""}`}
        title={has ? "Click to remove it from here" : "Click to add it here"}
        onClick={() => toggle(list)}
      >
        <span className="add-check" aria-hidden>
          {has ? "✓" : ""}
        </span>
        <span className="add-label">{label}</span>
      </button>
    );
  };

  return (
    <Popover anchor={anchor} onClose={() => onClose(true)} className="add-menu" role="menu" label={`Add ${track.name} to`}>
      <div ref={menu} onKeyDown={onKeyDown}>
        <div className="add-menu-head">
          Add <strong>{track.name}</strong> to
        </div>
        {set ? (
          item(
            set,
            <>
              Set <span className="muted">· {set.name}</span>
            </>,
          )
        ) : (
          // No set yet: adding creates one, as + always did.
          <button role="menuitem" className="add-item" onClick={() => onRequest({ tracks: [track], skipExisting: false })}>
            <span className="add-check" aria-hidden />
            <span className="add-label">
              Set <span className="muted">· starts a new set</span>
            </span>
          </button>
        )}
        {sublists.length > 0 && <div className="add-menu-section">Sublists</div>}
        {sublists.map((l) => item(l, l.name.trim() || <em className="muted">Untitled list</em>))}
        <button
          role="menuitem"
          className="add-item new"
          disabled={!set}
          title={set ? "Start a new sublist with this track" : "Start a set first"}
          onClick={() => {
            onRequest({ tracks: [track], skipExisting: false, to: NEW_SUBLIST });
            onClose(false); // the new list's name field takes the focus
          }}
        >
          <span className="add-check" aria-hidden>
            +
          </span>
          <span className="add-label">New sublist</span>
        </button>
        <div className="add-menu-foot">
          <span className="muted">Click a ticked list to take the track out.</span>
          <button className="small" onClick={() => onClose(true)}>
            Done
          </button>
        </div>
      </div>
    </Popover>
  );
}
