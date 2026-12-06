import { useCallback, useEffect, useState } from "react";
import type { StatusView, TrackView } from "../shared/types";
import type { ListRequest, ListSummary } from "./addRequest";
import { api } from "./api";
import { PlayerProvider } from "./player";
import { BeatportButton } from "./components/Beatport";
import { EnergyLegend } from "./components/bits";
import { Library } from "./components/Library";
import { PlayerBar } from "./components/PlayerBar";
import { ScreenshotImport } from "./components/ScreenshotImport";
import { SetPanel } from "./components/SetPanel";
import { Splitter } from "./components/Splitter";
import { DEFAULT_LAYOUT, splitTracks, useLayout } from "./layout";

/**
 * Top-level layout. Until Spotify is configured and you're logged in, it shows
 * a setup checklist. After that: the Set builder (library on the left, current
 * set on the right) and the Screenshot import tab.
 *
 * Data freshness: a `version` counter is bumped after anything changes data
 * (sync, lookup, edits, imports); components re-fetch when it changes.
 */
export function App() {
  const [status, setStatus] = useState<StatusView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"build" | "screens">("build");
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const [library, setLibrary] = useState<TrackView[]>([]);
  const [selected, setSelected] = useState<TrackView | null>(null);
  const [inSet, setInSet] = useState<Set<string>>(new Set());
  const [pendingAdd, setPendingAdd] = useState<ListRequest | null>(null);
  // The set and its sublists, for the library's "add to" menu.
  const [lists, setLists] = useState<ListSummary[] | null>(null);
  // Hiding the library gives the set the whole width, with sublists beside it. Remembered.
  const [libraryHidden, setLibraryHidden] = useState(() => localStorage.getItem("libraryHidden") === "1");
  // Panel sizes, set by dragging the borders between panels. Remembered.
  const [layout, setLayoutPart] = useLayout();
  const toggleLibrary = () =>
    setLibraryHidden((h) => {
      localStorage.setItem("libraryHidden", h ? "0" : "1");
      return !h;
    });

  const loadStatus = useCallback(
    () =>
      api<StatusView>("/api/status")
        .then(setStatus)
        .catch(() => setError("Can't reach the local server. Is `npm run dev` running?")),
    [],
  );
  useEffect(() => void loadStatus(), [loadStatus]);

  useEffect(() => {
    if (status?.loggedIn) api<TrackView[]>("/api/tracks").then(setLibrary).catch(() => undefined);
  }, [status?.loggedIn, version]);

  if (error) return <div className="setup">{error}</div>;
  if (!status) return <div className="setup">Loading…</div>;
  if (!status.spotifyConfigured || !status.loggedIn) return <Setup status={status} />;

  return (
    // The player lives at the top so playback continues while you switch tabs.
    <PlayerProvider enabled={status.playbackScopes}>
      <div className="app">
        <header className="topbar">
          <h1>Setline</h1>
          <nav>
            <button className={tab === "build" ? "tab active" : "tab"} onClick={() => setTab("build")}>
              Set builder
            </button>
            <button className={tab === "screens" ? "tab active" : "tab"} onClick={() => setTab("screens")}>
              Screenshot import
            </button>
          </nav>
          {tab === "build" && (
            <button
              className="library-toggle"
              onClick={toggleLibrary}
              aria-pressed={!libraryHidden}
              title={
                libraryHidden
                  ? "Show the library (sublists are hidden while it's shown)"
                  : "Hide the library: the set gets the whole width, with sublists beside it"
              }
            >
              <svg width="16" height="14" viewBox="0 0 16 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <rect x="1" y="1" width="14" height="12" rx="2" />
                <line x1="6" y1="1" x2="6" y2="13" />
              </svg>
              {libraryHidden ? "Show library" : "Hide library"}
            </button>
          )}
          <div className="user">
            <BeatportButton
              status={status}
              onChange={() => {
                void loadStatus();
                bump(); // logging out with "delete data" changes what tracks show
              }}
            />{" "}
            {status.user?.name}{" "}
            <button
              className="link"
              onClick={async () => {
                await api("/auth/logout", { body: {} });
                location.reload();
              }}
            >
              Log out
            </button>
          </div>
        </header>

        {tab === "build" ? (
          <main
            className={`builder ${libraryHidden ? "wide" : ""}`}
            style={libraryHidden ? undefined : { gridTemplateColumns: splitTracks(layout.library) }}
          >
            {!libraryHidden && (
            <Library
              status={status}
              version={version}
              bump={bump}
              reference={selected}
              inSet={inSet}
              lists={lists}
              onAdd={setPendingAdd}
            />
            )}
            {!libraryHidden && (
              <Splitter
                direction="columns"
                share={layout.library}
                defaultShare={DEFAULT_LAYOUT.library}
                minBefore={360}
                minAfter={420}
                label="Resize the library"
                onChange={(share) => setLayoutPart("library", share)}
              />
            )}
            <SetPanel
              version={version}
              library={library}
              wide={libraryHidden}
              split={libraryHidden ? layout.wide : layout.stacked}
              onSplitChange={(share) => setLayoutPart(libraryHidden ? "wide" : "stacked", share)}
              pendingAdd={pendingAdd}
              onPendingHandled={() => setPendingAdd(null)}
              onSelectionChange={setSelected}
              onTrackIdsChange={setInSet}
              onListsChange={setLists}
              beatport={Boolean(status.beatport)}
              bump={bump}
              onBeatportLost={() => void loadStatus()}
            />
          </main>
        ) : (
          <main>
            <ScreenshotImport status={status} bump={bump} />
          </main>
        )}

        <PlayerBar hasScopes={status.playbackScopes} />

        <footer className="muted">
          BPM/key data: Spotify Mix-mode screenshots (read by Claude or Ollama), your edits,{" "}
          {status.beatport && (
            <>
              <a href="https://www.beatport.com" target="_blank" rel="noreferrer">
                Beatport
              </a>
              ,{" "}
            </>
          )}
          <a href="https://reccobeats.com" target="_blank" rel="noreferrer">
            ReccoBeats
          </a>
          {status.getSongBpmConfigured && (
            <>
              {" "}
              and{" "}
              <a href="https://getsongbpm.com" target="_blank" rel="noreferrer">
                GetSongBPM
              </a>
            </>
          )}
          . Source tags: S = screenshot, M = manual, {status.beatport && "B = Beatport, "}R = ReccoBeats, G = GetSongBPM. Genre
          tags: data provided by{" "}
          <a href="https://www.discogs.com" target="_blank" rel="noreferrer">
            Discogs
          </a>
          {status.beatport && " and Beatport"} (outlined) and you (filled). <EnergyLegend />
        </footer>
      </div>
    </PlayerProvider>
  );
}

/** First-run checklist and the login button. */
function Setup({ status }: { status: StatusView }) {
  const check = (ok: boolean) => <span className={ok ? "ok" : "todo"}>{ok ? "✓" : "○"}</span>;
  return (
    <div className="setup">
      <h1>Setline</h1>
      <p>A few one-time steps before you can start:</p>
      <ol className="checklist">
        <li>
          {check(status.spotifyConfigured)} Create an app at{" "}
          <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer">
            developer.spotify.com/dashboard
          </a>{" "}
          (tick <em>Web API</em> and <em>Web Playback SDK</em>), add the redirect URI <code>{status.redirectUri}</code>, and put its Client ID in{" "}
          <code>.env</code> as <code>SPOTIFY_CLIENT_ID</code>. Then restart the server.
        </li>
        <li>
          {check(status.loggedIn)} Log in with Spotify.{" "}
          {status.spotifyConfigured && (
            <a className="button primary" href={`/auth/login?return=${encodeURIComponent(location.origin + "/")}`}>
              Log in with Spotify
            </a>
          )}
        </li>
        <li>
          {check(status.claudeConfigured || status.ollama.installed)} <em>Optional:</em> for screenshot import, either add{" "}
          <code>ANTHROPIC_API_KEY</code> to <code>.env</code> (Claude), or install{" "}
          <a href="https://ollama.com/download" target="_blank" rel="noreferrer">
            Ollama
          </a>{" "}
          and run <code>ollama pull {status.ollama.model}</code> (free, runs locally).
        </li>
        <li>
          {check(status.getSongBpmConfigured)} <em>Optional:</em> for the GetSongBPM fallback, add <code>GETSONGBPM_API_KEY</code>.
        </li>
        <li>
          {check(status.discogsConfigured)} <em>Optional:</em> for genre/style tags,{" "}
          <a href="https://www.discogs.com/settings/developers" target="_blank" rel="noreferrer">
            create a Discogs application
          </a>{" "}
          and add its consumer key and secret as <code>DISCOGS_KEY</code> and <code>DISCOGS_SECRET</code> (or a personal
          access token as <code>DISCOGS_TOKEN</code>).
        </li>
      </ol>
      <p className="muted">
        This page must be opened at <code>http://127.0.0.1</code>, not <code>localhost</code>: Spotify only accepts loopback IP
        addresses for local apps.
      </p>
    </div>
  );
}
