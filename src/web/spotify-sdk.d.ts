/**
 * Type declarations for the parts of Spotify's Web Playback SDK that Setline
 * uses. The SDK is a plain script (https://sdk.scdn.co/spotify-player.js) that
 * defines `window.Spotify` and then calls `window.onSpotifyWebPlaybackSDKReady`;
 * it doesn't ship TypeScript types, so these describe it by hand.
 * Reference: https://developer.spotify.com/documentation/web-playback-sdk/reference
 */

declare namespace Spotify {
  interface Image {
    url: string;
    height?: number | null;
    width?: number | null;
  }

  interface Track {
    id: string | null;
    uri: string;
    name: string;
    duration_ms: number;
    artists: { name: string; uri: string }[];
    album: { name: string; uri: string; images: Image[] };
    /** Set when Spotify "relinked" the track to another release; holds the ID you asked for. */
    linked_from?: { id: string | null; uri: string | null };
  }

  interface PlaybackState {
    paused: boolean;
    /** Milliseconds into the track, as of `timestamp`. */
    position: number;
    duration: number;
    /** When this state was produced (epoch ms). */
    timestamp: number;
    track_window: { current_track: Track; previous_tracks: Track[]; next_tracks: Track[] };
  }

  interface Error {
    message: string;
  }

  interface PlayerInit {
    name: string;
    /** Called whenever the SDK needs a (fresh) access token. */
    getOAuthToken: (cb: (token: string) => void) => void;
    /** 0–1. */
    volume?: number;
    enableMediaSession?: boolean;
  }

  type ErrorType = "initialization_error" | "authentication_error" | "account_error" | "playback_error";

  class Player {
    constructor(options: PlayerInit);
    connect(): Promise<boolean>;
    disconnect(): void;
    addListener(event: "ready" | "not_ready", cb: (data: { device_id: string }) => void): boolean;
    addListener(event: "player_state_changed", cb: (state: PlaybackState | null) => void): boolean;
    addListener(event: ErrorType, cb: (error: Error) => void): boolean;
    addListener(event: "autoplay_failed", cb: () => void): boolean;
    getCurrentState(): Promise<PlaybackState | null>;
    getVolume(): Promise<number>;
    setVolume(volume: number): Promise<void>;
    pause(): Promise<void>;
    resume(): Promise<void>;
    togglePlay(): Promise<void>;
    seek(positionMs: number): Promise<void>;
    previousTrack(): Promise<void>;
    nextTrack(): Promise<void>;
    /** Must be called from a click (or other user gesture) so the browser allows audio. */
    activateElement(): Promise<void>;
  }
}

interface Window {
  Spotify?: typeof Spotify;
  onSpotifyWebPlaybackSDKReady?: () => void;
}
