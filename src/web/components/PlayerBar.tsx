import { formatDuration } from "../../shared/music";
import { cueInFor, useLivePosition, usePlayer } from "../player";

/**
 * What ▶ and a double-click on a track do: if that track is the one loaded,
 * pause/resume it; otherwise play the list from that track, starting one
 * minute in (see CUE_IN_MS). The rest of the list follows, so ⏭ moves on.
 */
export function usePlayTrack() {
  const player = usePlayer();
  return (trackIds: string[], index: number, durationMs: number) => {
    if (player.phase !== "ready") return;
    if (player.now?.trackId === trackIds[index]) player.toggle();
    else void player.play(trackIds, index, cueInFor(durationMs));
  };
}

/**
 * A ▶ button for a track in a list; see usePlayTrack for what it does. On the
 * track that's currently loaded it shows ❚❚ while playing.
 */
export function PlayButton({
  trackIds,
  index,
  durationMs,
  label,
}: {
  trackIds: string[];
  index: number;
  durationMs: number;
  label: string;
}) {
  const player = usePlayer();
  const playTrack = usePlayTrack();
  const id = trackIds[index];
  const isCurrent = player.now?.trackId === id;
  const playing = isCurrent && !player.now!.paused;
  const ready = player.phase === "ready";
  return (
    <button
      className={`play ${isCurrent ? "current" : ""}`}
      disabled={!ready}
      title={ready ? (playing ? `Pause ${label}` : `Play ${label}`) : "Player not ready (see the player bar)"}
      aria-label={playing ? `Pause ${label}` : `Play ${label}`}
      onClick={(e) => {
        e.stopPropagation(); // don't also select the row
        playTrack(trackIds, index, durationMs);
      }}
    >
      {playing ? "❚❚" : "▶"}
    </button>
  );
}

/**
 * The player bar at the bottom of the window. Without the playback
 * permissions (logins from before playback existed) it offers a re-login.
 */
export function PlayerBar({ hasScopes }: { hasScopes: boolean }) {
  if (!hasScopes) {
    return (
      <div className="player-bar">
        <span className="muted">
          Playback needs extra Spotify permissions that this login doesn't have yet.
        </span>
        <a className="button" href={`/auth/login?return=${encodeURIComponent(location.origin + "/")}`}>
          Log in again to enable playback
        </a>
      </div>
    );
  }
  return <ConnectedBar />;
}

function ConnectedBar() {
  const player = usePlayer();
  const { now } = player;
  const position = useLivePosition(now);
  const ready = player.phase === "ready";

  return (
    <div className="player-bar" aria-label="Player">
      <div className="now-playing">
        {now?.imageUrl ? <img src={now.imageUrl} alt="" width={40} height={40} /> : <span className="img-ph big" />}
        <div className="np-text">
          {now ? (
            <>
              <div className="np-title">{now.name}</div>
              <div className="muted">{now.artists}</div>
            </>
          ) : (
            <div className="muted">
              {player.phase === "connecting" && "Connecting the Spotify player…"}
              {player.phase === "ready" && "Press ▶ on a track to play it here."}
              {player.phase === "error" && "Playback unavailable"}
            </div>
          )}
        </div>
      </div>

      <div className="transport">
        <button onClick={player.previous} disabled={!ready || !now} aria-label="Previous track" title="Previous track">
          ⏮
        </button>
        <button
          className="primary round"
          onClick={player.toggle}
          disabled={!ready || !now}
          aria-label={now && !now.paused ? "Pause" : "Play"}
        >
          {now && !now.paused ? "❚❚" : "▶"}
        </button>
        <button onClick={player.next} disabled={!ready || !now} aria-label="Next track" title="Next track">
          ⏭
        </button>
        <span className="time num">{formatDuration(position)}</span>
        <input
          type="range"
          className="seek"
          min={0}
          max={now?.durationMs || 1}
          step={1000}
          value={position}
          disabled={!ready || !now}
          onChange={(e) => player.seek(Number(e.target.value))}
          aria-label="Position in track"
        />
        <span className="time num">{now ? `-${formatDuration(Math.max(0, now.durationMs - position))}` : "0:00"}</span>
      </div>

      <div className="player-side">
        {player.message && (
          <span className={player.phase === "error" ? "player-msg error" : "player-msg"} role="status">
            {player.message}
          </span>
        )}
        <label className="volume" title="Volume">
          <span aria-hidden>🔊</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={player.volume}
            onChange={(e) => player.setVolume(Number(e.target.value))}
            aria-label="Volume"
          />
        </label>
      </div>
    </div>
  );
}
