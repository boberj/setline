import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "./api";

/**
 * Playback inside Setline, using Spotify's Web Playback SDK.
 *
 * How it fits together:
 * 1. The SDK script turns this browser tab into a Spotify Connect device
 *    called "Setline" (you'd see it in Spotify's device list too).
 * 2. The SDK needs an access token to stream; it asks for one through
 *    `getOAuthToken`, which we answer from the local server
 *    (/api/player/token), since that's where the login lives.
 * 3. To start something specific ("this set, from track 5"), we ask the server
 *    to call Spotify's Start Playback endpoint with this tab's device ID.
 *    Everything after that (pause, seek, skip, volume) goes straight through
 *    the SDK.
 * 4. The SDK reports changes with `player_state_changed`; the UI shows the
 *    current track and highlights it in the library and the set.
 *
 * Requirements: Spotify Premium, a login that granted the `streaming` and
 * `user-modify-playback-state` scopes, and a browser with DRM (Widevine)
 * support (Chrome, Edge, Firefox, Safari).
 */

const SDK_URL = "https://sdk.scdn.co/spotify-player.js";
const VOLUME_KEY = "playerVolume";

/** How far before the end of the outgoing track a transition preview starts. */
export const PREVIEW_LEAD_MS = 30_000;

/**
 * Where a track starts when you press ▶ (or double-click it): one minute in,
 * past the DJ-friendly intro, so you hear the body of the track right away.
 * Very short tracks start earlier, so there's always something left to hear.
 */
export const CUE_IN_MS = 60_000;
export const cueInFor = (durationMs: number) => Math.max(0, Math.min(CUE_IN_MS, durationMs - 30_000));

export interface NowPlaying {
  /** The Spotify track ID as we know it (the original ID if Spotify relinked the track). */
  trackId: string | null;
  name: string;
  artists: string;
  imageUrl: string | null;
  durationMs: number;
  /** Position when this state arrived; see `receivedAt`. */
  positionMs: number;
  receivedAt: number;
  paused: boolean;
}

type Phase = "off" | "connecting" | "ready" | "error";

interface PlayerApi {
  phase: Phase;
  /** A problem worth showing (e.g. "needs Premium"), or null. */
  message: string | null;
  now: NowPlaying | null;
  volume: number;
  /** Play `trackIds` starting at `startIndex`, optionally `positionMs` into that track. */
  play: (trackIds: string[], startIndex: number, positionMs?: number) => Promise<void>;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  seek: (ms: number) => void;
  setVolume: (v: number) => void;
}

const PlayerContext = createContext<PlayerApi | null>(null);

export function usePlayer(): PlayerApi {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error("usePlayer must be used inside <PlayerProvider>");
  return ctx;
}

/** Load the SDK script once; resolves when `window.Spotify` exists. */
let sdkPromise: Promise<void> | null = null;
function loadSdk(): Promise<void> {
  sdkPromise ??= new Promise<void>((resolve, reject) => {
    if (window.Spotify) return resolve();
    window.onSpotifyWebPlaybackSDKReady = () => resolve();
    const script = document.createElement("script");
    script.src = SDK_URL;
    script.async = true;
    script.onerror = () => {
      sdkPromise = null; // allow a retry on the next mount
      reject(new Error("Couldn't load Spotify's player script. Check your internet connection, or an ad blocker."));
    };
    document.head.appendChild(script);
  });
  return sdkPromise;
}

/** Turn an SDK state into what the UI needs. */
function toNowPlaying(s: Spotify.PlaybackState): NowPlaying {
  const t = s.track_window.current_track;
  return {
    trackId: t.linked_from?.id ?? t.id,
    name: t.name,
    artists: t.artists.map((a) => a.name).join(", "),
    // Images come in several sizes; the smallest is plenty for a 48px thumbnail.
    imageUrl: [...t.album.images].sort((a, b) => (a.width ?? 0) - (b.width ?? 0))[0]?.url ?? null,
    // Spotify's docs show `duration` on the state in one example but not in the
    // state's field list, so fall back to the track's own length.
    durationMs: s.duration || t.duration_ms || 0,
    positionMs: s.position,
    receivedAt: Date.now(),
    paused: s.paused,
  };
}

export function PlayerProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>("off");
  const [message, setMessage] = useState<string | null>(null);
  const [now, setNow] = useState<NowPlaying | null>(null);
  const [volume, setVolumeState] = useState(() => Number(localStorage.getItem(VOLUME_KEY) ?? 0.7));
  const playerRef = useRef<Spotify.Player | null>(null);
  const deviceRef = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let player: Spotify.Player | null = null;
    setPhase("connecting");

    loadSdk()
      .then(() => {
        if (cancelled || !window.Spotify) return;
        player = new window.Spotify.Player({
          name: "Setline",
          volume,
          // Lets the OS media keys and lock-screen controls work.
          enableMediaSession: true,
          getOAuthToken: (cb) => {
            api<{ accessToken: string }>("/api/player/token")
              .then((t) => cb(t.accessToken))
              .catch((e: Error) => {
                setPhase("error");
                setMessage(e.message);
              });
          },
        });
        playerRef.current = player;

        player.addListener("ready", ({ device_id }) => {
          deviceRef.current = device_id;
          setPhase("ready");
          setMessage(null);
        });
        player.addListener("not_ready", () => {
          // The device dropped offline (e.g. network blip); the SDK reconnects by itself.
          deviceRef.current = null;
          setPhase("connecting");
          setMessage("Player offline, reconnecting…");
        });
        player.addListener("player_state_changed", (state) => setNow(state ? toNowPlaying(state) : null));

        const fail = (text: string) => () => {
          setPhase("error");
          setMessage(text);
        };
        player.addListener("account_error", fail("Playback needs Spotify Premium."));
        player.addListener(
          "authentication_error",
          fail("Spotify rejected the playback login. Log out and log in again (playback needs the new permissions)."),
        );
        player.addListener(
          "initialization_error",
          fail("This browser can't play Spotify audio (it needs DRM support). Use Chrome, Edge, Firefox or Safari."),
        );
        // Playback errors are usually about one track (e.g. unavailable in your country): report, keep going.
        player.addListener("playback_error", (e) => setMessage(`Couldn't play that: ${e.message}`));
        player.addListener("autoplay_failed", () => setMessage("The browser blocked autoplay: press ▶ to start."));

        void player.connect().then((ok) => {
          if (!ok && !cancelled) fail("Couldn't connect the Spotify player.")();
        });
      })
      .catch((e: Error) => {
        if (cancelled) return;
        setPhase("error");
        setMessage(e.message);
      });

    return () => {
      cancelled = true;
      player?.disconnect();
      playerRef.current = null;
      deviceRef.current = null;
    };
    // `volume` is only the starting volume; changing it later goes through setVolume.
  }, [enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  const play = useCallback(async (trackIds: string[], startIndex: number, positionMs = 0) => {
    const player = playerRef.current;
    const deviceId = deviceRef.current;
    if (!player || !deviceId) return;
    // Browsers only allow audio after a user gesture; this must run inside the click.
    void player.activateElement();
    const body = { deviceId, trackIds: trackIds.slice(startIndex, startIndex + 100), positionMs };
    try {
      await api("/api/player/play", { body });
      setMessage(null);
    } catch (e) {
      // Right after "ready", Spotify sometimes doesn't know the new device yet: retry once.
      if (/404/.test((e as Error).message)) {
        await new Promise((r) => setTimeout(r, 1000));
        await api("/api/player/play", { body }).catch((e2: Error) => setMessage(e2.message));
      } else setMessage((e as Error).message);
    }
  }, []);

  const value = useMemo<PlayerApi>(
    () => ({
      phase,
      message,
      now,
      volume,
      play,
      toggle: () => void playerRef.current?.togglePlay(),
      next: () => void playerRef.current?.nextTrack(),
      previous: () => void playerRef.current?.previousTrack(),
      seek: (ms) => {
        void playerRef.current?.seek(Math.round(ms));
        // Show the new position right away rather than waiting for Spotify's state update.
        setNow((n) => (n ? { ...n, positionMs: ms, receivedAt: Date.now() } : n));
      },
      setVolume: (v) => {
        setVolumeState(v);
        localStorage.setItem(VOLUME_KEY, String(v));
        void playerRef.current?.setVolume(v);
      },
    }),
    [phase, message, now, volume, play],
  );

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

/** The current position, ticking forward while playing (the SDK only reports changes). */
export function useLivePosition(now: NowPlaying | null): number {
  const [, force] = useState(0);
  useEffect(() => {
    if (!now || now.paused) return;
    const timer = setInterval(() => force((x) => x + 1), 250);
    return () => clearInterval(timer);
  }, [now]);
  if (!now) return 0;
  const elapsed = now.paused ? 0 : Date.now() - now.receivedAt;
  return Math.min(now.durationMs || Infinity, now.positionMs + elapsed);
}
