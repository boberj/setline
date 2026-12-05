import crypto from "node:crypto";
import { config, PLAYBACK_SCOPES, SPOTIFY_SCOPES } from "./config";
import { db, kvDelete, kvGet, kvSet, tx, upsertTrack, type TrackRecord } from "./db";

/**
 * Spotify Web API client.
 *
 * Login uses the "Authorization Code with PKCE" flow: instead of a client
 * secret, we create a random one-time `code_verifier`, send its SHA-256 hash
 * with the login request, and prove we own it when exchanging the code for
 * tokens. Tokens are stored in the local SQLite database and refreshed
 * automatically when they expire (after about an hour).
 *
 * The endpoints used here reflect Spotify's February 2026 API changes:
 * playlist contents are read and written through `/playlists/{id}/items`
 * (formerly `/tracks`), playlists are created with `POST /me/playlists`, and
 * apps in Development Mode can only read the *contents* of playlists the
 * logged-in user owns or collaborates on.
 */

const API = "https://api.spotify.com/v1";
const ACCOUNTS = "https://accounts.spotify.com";

export class SpotifyError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

interface Tokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** Scopes the user actually granted (space-separated, as Spotify returns them). */
  scope?: string;
}

export interface SpotifyUser {
  id: string;
  name: string;
}

const base64url = (buf: Buffer) => buf.toString("base64url");

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

/** Build the Spotify login URL and remember the PKCE verifier for the callback. */
export function buildLoginUrl(returnTo: string): string {
  if (!config.spotifyClientId) throw new SpotifyError(500, "SPOTIFY_CLIENT_ID is not set in .env");
  const verifier = base64url(crypto.randomBytes(48));
  const challenge = base64url(crypto.createHash("sha256").update(verifier).digest());
  const state = base64url(crypto.randomBytes(16));
  kvSet("pkce", { verifier, state, returnTo });
  const params = new URLSearchParams({
    response_type: "code",
    client_id: config.spotifyClientId,
    scope: SPOTIFY_SCOPES.join(" "),
    redirect_uri: config.spotifyRedirectUri,
    code_challenge_method: "S256",
    code_challenge: challenge,
    state,
  });
  return `${ACCOUNTS}/authorize?${params}`;
}

/** Handle Spotify's redirect back to us: exchange the code for tokens. Returns where to send the browser. */
export async function handleCallback(code: string, state: string): Promise<string> {
  const pkce = kvGet<{ verifier: string; state: string; returnTo: string }>("pkce");
  if (!pkce || pkce.state !== state) throw new SpotifyError(400, "Login state mismatch. Please try logging in again.");
  kvDelete("pkce");
  await requestTokens({
    grant_type: "authorization_code",
    code,
    redirect_uri: config.spotifyRedirectUri,
    client_id: config.spotifyClientId,
    code_verifier: pkce.verifier,
  });
  const me = (await spotify("/me")) as { id: string; display_name: string | null };
  kvSet("user", { id: me.id, name: me.display_name || me.id } satisfies SpotifyUser);
  return pkce.returnTo;
}

export function logout(): void {
  kvDelete("tokens");
  kvDelete("user");
}

export function currentUser(): SpotifyUser | null {
  return kvGet<SpotifyUser>("user");
}

async function requestTokens(body: Record<string, string>): Promise<Tokens> {
  const res = await fetch(`${ACCOUNTS}/api/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  const json = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !json.access_token) {
    throw new SpotifyError(401, `Spotify token request failed: ${json.error_description || json.error || res.status}`);
  }
  const previous = kvGet<Tokens>("tokens");
  const tokens: Tokens = {
    accessToken: json.access_token,
    // A refresh response may omit the refresh token; keep the old one then.
    refreshToken: json.refresh_token || previous?.refreshToken || "",
    expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
    // Refresh responses normally repeat the scopes; keep the old ones if not.
    scope: json.scope ?? previous?.scope,
  };
  kvSet("tokens", tokens);
  return tokens;
}

/**
 * Can this login use playback? Logins from before playback was added lack the
 * scopes. An unknown scope list (very old stored tokens) counts as "no", which
 * at worst makes the UI suggest logging in again.
 */
export function hasPlaybackScopes(): boolean {
  const granted = new Set((kvGet<Tokens>("tokens")?.scope ?? "").split(" "));
  return PLAYBACK_SCOPES.every((s) => granted.has(s));
}

/**
 * A current access token for the Web Playback SDK, which runs in the browser
 * and needs one to stream. Refreshed here first if it's about to expire.
 */
export async function playerToken(): Promise<{ accessToken: string; expiresAt: number }> {
  const accessTokenValue = await accessToken();
  return { accessToken: accessTokenValue, expiresAt: kvGet<Tokens>("tokens")!.expiresAt };
}

/**
 * Start playing a list of tracks on a device (here: the browser player).
 * Spotify's `offset` option only works with album/playlist contexts, not a
 * plain track list, so callers pass the list starting at the track they
 * want; `positionMs` starts partway into that first track.
 */
export async function playTracks(deviceId: string, trackIds: string[], positionMs = 0): Promise<void> {
  await spotify(`/me/player/play?device_id=${encodeURIComponent(deviceId)}`, {
    method: "PUT",
    body: { uris: trackIds.map((id) => `spotify:track:${id}`), position_ms: Math.max(0, Math.round(positionMs)) },
  });
}

async function accessToken(forceRefresh = false): Promise<string> {
  const tokens = kvGet<Tokens>("tokens");
  if (!tokens) throw new SpotifyError(401, "Not logged in to Spotify.");
  // Refresh a minute early so a request never starts with an about-to-expire token.
  if (forceRefresh || Date.now() > tokens.expiresAt - 60_000) {
    const fresh = await requestTokens({
      grant_type: "refresh_token",
      refresh_token: tokens.refreshToken,
      client_id: config.spotifyClientId,
    });
    return fresh.accessToken;
  }
  return tokens.accessToken;
}

// ---------------------------------------------------------------------------
// Generic request helper
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Call the Spotify API. `pathOrUrl` may be a path ("/me") or a full `next`
 * URL from a paged response. Handles token refresh (401) and rate limiting
 * (429, waiting for the number of seconds Spotify asks for).
 */
export async function spotify(pathOrUrl: string, init: { method?: string; body?: unknown } = {}): Promise<unknown> {
  const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${API}${pathOrUrl}`;
  let refreshed = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${await accessToken(refreshed)}`,
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });

    if (res.status === 401 && !refreshed) {
      refreshed = true;
      continue;
    }
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after") ?? 5);
      // Development-mode quotas are shared across all your apps. Long waits mean
      // the daily quota is spent; tell the user instead of hanging.
      if (wait > 60) throw new SpotifyError(429, `Spotify rate limit reached; try again in ${Math.ceil(wait / 60)} minutes.`);
      await sleep(wait * 1000);
      continue;
    }
    if (res.status === 204) return null;
    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    if (!res.ok) {
      const err = json?.error as { message?: string } | undefined;
      throw new SpotifyError(res.status, `Spotify ${res.status}: ${err?.message ?? text.slice(0, 200)}`);
    }
    return json;
  }
  throw new SpotifyError(503, "Spotify did not respond successfully after several attempts.");
}

/** Follow a paged endpoint's `next` links and collect every item. */
async function allPages<T>(firstPath: string): Promise<T[]> {
  const out: T[] = [];
  let next: string | null = firstPath;
  while (next) {
    const page = (await spotify(next)) as { items: T[]; next: string | null };
    out.push(...page.items);
    next = page.next;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Converting Spotify objects into our track records
// ---------------------------------------------------------------------------

interface SpotifyTrack {
  id: string | null;
  uri: string;
  name: string;
  type?: string;
  is_local?: boolean;
  duration_ms: number;
  artists: { name: string }[];
  album?: { name: string; images?: { url: string; width?: number }[] };
  external_ids?: { isrc?: string };
}

/** Convert a Spotify track, skipping local files and podcast episodes (they have no usable ID). */
export function toTrackRecord(t: SpotifyTrack | null | undefined): TrackRecord | null {
  if (!t || !t.id || t.is_local || (t.type && t.type !== "track")) return null;
  const images = t.album?.images ?? [];
  // Prefer a small (~300px) cover: good enough for the UI and quick to load.
  const image = images.find((i) => (i.width ?? 0) <= 320) ?? images.at(-1) ?? images[0];
  return {
    id: t.id,
    uri: t.uri,
    name: t.name,
    artists: t.artists.map((a) => a.name),
    album: t.album?.name ?? "",
    durationMs: t.duration_ms,
    imageUrl: image?.url ?? null,
    isrc: t.external_ids?.isrc ?? null,
  };
}

// ---------------------------------------------------------------------------
// Playlists
// ---------------------------------------------------------------------------

interface SpotifyPlaylist {
  id: string;
  name: string;
  owner: { id: string; display_name?: string | null };
  collaborative?: boolean;
  images?: { url: string }[] | null;
  snapshot_id: string;
  // After Feb 2026 the track summary is called `items`; older responses used `tracks`.
  items?: { total: number } | null;
  tracks?: { total: number } | null;
}

/** Fetch the user's playlist list from Spotify and store it. */
export async function refreshPlaylists(): Promise<void> {
  const user = currentUser();
  if (!user) throw new SpotifyError(401, "Not logged in to Spotify.");
  const lists = await allPages<SpotifyPlaylist | null>("/me/playlists?limit=50");

  // Liked Songs isn't a real playlist, but DJs often dig from it, so we show it
  // as one. Its total comes from a cheap 1-item request.
  let likedTotal = 0;
  try {
    likedTotal = ((await spotify("/me/tracks?limit=1")) as { total: number }).total;
  } catch {
    // The user-library-read scope may be missing on an older login; ignore.
  }

  tx(() => {
    const keep = new Set<string>(["liked"]);
    const upsert = db.prepare(`
      INSERT INTO playlists (id, name, owner_id, owner_name, image_url, track_count, snapshot_id, readable, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, owner_id = excluded.owner_id,
        owner_name = excluded.owner_name, image_url = excluded.image_url, track_count = excluded.track_count,
        snapshot_id = excluded.snapshot_id, readable = excluded.readable, sort_order = excluded.sort_order
    `);
    upsert.run("liked", "Liked Songs", user.id, user.name, null, likedTotal, null, 1, -1);
    lists.forEach((p, i) => {
      if (!p) return;
      keep.add(p.id);
      // Development Mode only exposes the contents of playlists you own or collaborate on.
      const readable = p.owner.id === user.id || Boolean(p.collaborative);
      upsert.run(
        p.id,
        p.name,
        p.owner.id,
        p.owner.display_name || p.owner.id,
        p.images?.[0]?.url ?? null,
        p.items?.total ?? p.tracks?.total ?? 0,
        p.snapshot_id,
        readable ? 1 : 0,
        i,
      );
    });
    // Forget playlists that were deleted or unfollowed in Spotify.
    const existing = db.prepare("SELECT id FROM playlists").all() as { id: string }[];
    for (const { id } of existing) {
      if (!keep.has(id)) db.prepare("DELETE FROM playlists WHERE id = ?").run(id);
    }
  });
}

interface PlaylistEntry {
  // Feb 2026 renamed `track` → `item`; accept both so the app survives either shape.
  item?: SpotifyTrack | null;
  track?: SpotifyTrack | null;
}

/** Download a playlist's tracks and store them locally. Returns the number of tracks stored. */
export async function syncPlaylist(playlistId: string): Promise<number> {
  let records: TrackRecord[];
  if (playlistId === "liked") {
    const saved = await allPages<{ track: SpotifyTrack }>("/me/tracks?limit=50");
    records = saved.map((s) => toTrackRecord(s.track)).filter((r): r is TrackRecord => r !== null);
  } else {
    let entries: PlaylistEntry[];
    try {
      entries = await allPages<PlaylistEntry>(`/playlists/${encodeURIComponent(playlistId)}/items?limit=50`);
    } catch (err) {
      if (err instanceof SpotifyError && (err.status === 403 || err.status === 404)) {
        db.prepare("UPDATE playlists SET readable = 0 WHERE id = ?").run(playlistId);
        throw new SpotifyError(
          403,
          "Spotify doesn't let this app read that playlist's tracks (apps in Development Mode can only read playlists you own). " +
            "Workaround: in Spotify, select all its tracks and add them to a new playlist of your own.",
        );
      }
      throw err;
    }
    records = entries.map((e) => toTrackRecord(e.item ?? e.track)).filter((r): r is TrackRecord => r !== null);
  }

  tx(() => {
    for (const r of records) upsertTrack(r);
    db.prepare("DELETE FROM playlist_tracks WHERE playlist_id = ?").run(playlistId);
    const ins = db.prepare("INSERT INTO playlist_tracks (playlist_id, position, track_id) VALUES (?, ?, ?)");
    records.forEach((r, i) => ins.run(playlistId, i, r.id));
    db.prepare("UPDATE playlists SET synced_at = datetime('now'), track_count = ?, readable = 1 WHERE id = ?").run(
      records.length,
      playlistId,
    );
  });
  return records.length;
}

/**
 * Search Spotify's catalog for tracks. Development Mode caps search results at
 * 10 per request, so we ask for 10 and store whatever comes back.
 */
export async function searchTracks(query: string): Promise<string[]> {
  const params = new URLSearchParams({ q: query, type: "track", limit: "10" });
  const res = (await spotify(`/search?${params}`)) as { tracks: { items: SpotifyTrack[] } };
  const records = res.tracks.items.map(toTrackRecord).filter((r): r is TrackRecord => r !== null);
  tx(() => records.forEach(upsertTrack));
  return records.map((r) => r.id);
}

/**
 * Write a set to Spotify as a playlist. If the set was pushed before and that
 * playlist still exists, its contents are replaced (so the playlist stays the
 * same and any Mix-mode transitions you made for it in Spotify may need
 * revisiting); otherwise a new private playlist is created.
 */
export async function pushPlaylist(opts: {
  existingId: string | null;
  name: string;
  description: string;
  uris: string[];
}): Promise<string> {
  let playlistId = opts.existingId;
  if (playlistId) {
    try {
      await spotify(`/playlists/${playlistId}`, {
        method: "PUT",
        body: { name: opts.name, description: opts.description },
      });
    } catch (err) {
      if (err instanceof SpotifyError && (err.status === 404 || err.status === 403)) playlistId = null;
      else throw err;
    }
  }
  if (!playlistId) {
    const created = (await spotify("/me/playlists", {
      method: "POST",
      body: { name: opts.name, description: opts.description, public: false },
    })) as { id: string };
    playlistId = created.id;
  }

  // Spotify accepts at most 100 items per request: replace with the first 100
  // (PUT), then append the rest (POST) in batches.
  const first = opts.uris.slice(0, 100);
  await spotify(`/playlists/${playlistId}/items`, { method: "PUT", body: { uris: first } });
  for (let i = 100; i < opts.uris.length; i += 100) {
    await spotify(`/playlists/${playlistId}/items`, { method: "POST", body: { uris: opts.uris.slice(i, i + 100) } });
  }
  return playlistId;
}
