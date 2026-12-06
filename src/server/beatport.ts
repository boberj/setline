import { pickBeatportTrack, type BeatportHit, type BeatportTrack, type TrackForBeatport } from "./beatportMatch";
import { config } from "./config";
import { kvDelete, kvGet, kvSet } from "./db";
import { normalizeTitle } from "./text";

/**
 * Read-only Beatport lookups with your own Beatport login.
 *
 * Beatport has no public API: its v4 API is meant for partners. What it does
 * have is the same login its own API documentation page uses, so a program can
 * log in as you and read the catalogue the way that page does. This module
 * does exactly that, and nothing more:
 *
 * - **Read-only.** It only reads catalogue entries (tracks: BPM, key, genre).
 *   It never touches your account, playlists, carts or purchases.
 * - **Light.** It's only asked about tracks in your sets and sublists, looks
 *   each one up once (hits and misses are remembered), and spaces requests
 *   out. No crawling, no charts, no bulk downloads.
 * - **Your password is not kept.** It is sent to Beatport once, to log in,
 *   and then forgotten; only the access tokens Beatport hands back are stored,
 *   in the local database (like the Spotify tokens). Logging out deletes them.
 *
 * This is still use of a private API that Beatport's terms don't invite, so
 * it's opt-in and the UI says so where you log in.
 *
 * The login, step by step (the same one the open-source beets-beatport4
 * plugin uses):
 * 1. Find the API client ID that Beatport's own docs page uses: it's in the
 *    page's JavaScript.
 * 2. POST the username and password to /auth/login/; the reply sets a session cookie.
 * 3. With that cookie, ask /auth/o/authorize/ for an authorization code; it
 *    answers with a redirect whose address carries `?code=…`.
 * 4. Swap the code for an access token (valid ~10 hours) and a refresh token at /auth/o/token/.
 */

const UA = "Setline/1.0";
/** Seconds between Beatport requests. Deliberately slow: a set takes a minute or two, once. */
const PACE_MS = 2000;
/** Refresh the access token this long before it runs out. */
const EXPIRY_MARGIN_MS = 5 * 60_000;
const KV_KEY = "beatport";

const api = () => config.beatportApiUrl;
const redirectUri = () => `${api()}/auth/o/post-message/`;

/** An error with a message meant for the UI, and the HTTP status the local server should answer with. */
export class BeatportError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

interface StoredLogin {
  username: string;
  accessToken: string;
  refreshToken: string | null;
  /** Milliseconds since 1970. */
  expiresAt: number;
}

interface TokenReply {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Logging in and out
// ---------------------------------------------------------------------------

/** Who is logged in to Beatport, or null. */
export function beatportUser(): { username: string } | null {
  const login = kvGet<StoredLogin>(KV_KEY);
  return login ? { username: login.username } : null;
}

export function beatportLogout(): void {
  kvDelete(KV_KEY);
}

let clientId: string | null = null;

/** Step 1: the client ID Beatport's docs page logs in with (cached until the server restarts). */
async function getClientId(): Promise<string> {
  if (clientId) return clientId;
  const page = await fetch(`${api()}/docs/`, { headers: { "User-Agent": UA } });
  if (!page.ok) throw new BeatportError(502, `Couldn't reach Beatport (${page.status}).`);
  const html = await page.text();
  for (const [, src] of html.matchAll(/src=["']([^"']+\.js)["']/g)) {
    const js = await fetch(new URL(src!, api()), { headers: { "User-Agent": UA } }).then((r) => (r.ok ? r.text() : ""));
    const m = /API_CLIENT_ID:\s*['"]([^'"]+)['"]/.exec(js);
    if (m) return (clientId = m[1]!);
  }
  throw new BeatportError(502, "Beatport's login page has changed, so Setline can't log in any more. Look for a Setline update.");
}

/**
 * Log in with a Beatport username and password. The password is used for
 * this one request to Beatport and not stored anywhere.
 */
export async function beatportLogin(username: string, password: string): Promise<{ username: string }> {
  const id = await getClientId();

  // Step 2: the session cookie.
  const login = await fetch(`${api()}/auth/login/`, {
    method: "POST",
    headers: { "User-Agent": UA, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ username, password }),
    redirect: "manual",
  });
  const who = (await login.json().catch(() => null)) as { username?: string; detail?: string } | null;
  if (!login.ok || !who?.username) {
    throw new BeatportError(401, who?.detail ? `Beatport: ${who.detail}` : "Beatport didn't accept that username and password.");
  }
  // Keep only "name=value" of each cookie, as a browser would send them back.
  const cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

  // Step 3: the authorization code, from the redirect's address.
  const authorize = await fetch(
    `${api()}/auth/o/authorize/?${new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: redirectUri() })}`,
    { headers: { "User-Agent": UA, Cookie: cookie }, redirect: "manual" },
  );
  const location = authorize.headers.get("location");
  const code = location ? new URL(location, api()).searchParams.get("code") : null;
  if (!code) throw new BeatportError(502, "Beatport logged you in but didn't hand out an access code. Try again later.");

  // Step 4: tokens.
  const tokens = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: redirectUri(), client_id: id });
  if (!tokens) throw new BeatportError(502, "Beatport didn't hand out an access token. Try again later.");
  kvSet(KV_KEY, { ...tokens, username: who.username } satisfies StoredLogin);
  return { username: who.username };
}

/** POST to /auth/o/token/ (parameters in the query string, as Beatport's docs page sends them). */
async function tokenRequest(params: Record<string, string>): Promise<Omit<StoredLogin, "username"> | null> {
  const res = await fetch(`${api()}/auth/o/token/?${new URLSearchParams(params)}`, {
    method: "POST",
    headers: { "User-Agent": UA, Accept: "application/json" },
  });
  const json = (await res.json().catch(() => null)) as TokenReply | null;
  if (!res.ok || !json?.access_token) return null;
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? null,
    expiresAt: Date.now() + (json.expires_in ?? 36_000) * 1000,
  };
}

/**
 * A valid access token, refreshed first if it's about to run out. When it
 * can't be refreshed, the login is forgotten and you're asked to log in again.
 */
async function accessToken(forceRefresh = false): Promise<string> {
  const login = kvGet<StoredLogin>(KV_KEY);
  if (!login) throw new BeatportError(401, "Log in to Beatport first.");
  if (!forceRefresh && login.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return login.accessToken;
  const fresh = login.refreshToken
    ? await tokenRequest({ grant_type: "refresh_token", refresh_token: login.refreshToken, client_id: await getClientId() })
    : null;
  if (!fresh) {
    beatportLogout();
    throw new BeatportError(401, "Your Beatport login has expired. Log in to Beatport again.");
  }
  kvSet(KV_KEY, { ...login, ...fresh, refreshToken: fresh.refreshToken ?? login.refreshToken });
  return fresh.accessToken;
}

// ---------------------------------------------------------------------------
// Catalogue reads
// ---------------------------------------------------------------------------

let nextRequestAt = 0;

/** A paced, read-only GET from the catalogue. */
async function beatportGet<T>(path: string, params: Record<string, string>): Promise<T> {
  const url = `${api()}${path}?${new URLSearchParams(params)}`;
  let refreshed = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    const wait = nextRequestAt - Date.now();
    if (wait > 0) await sleep(wait);
    nextRequestAt = Date.now() + PACE_MS;
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json", Authorization: `Bearer ${await accessToken(refreshed)}` },
    });
    if (res.status === 401 && !refreshed) {
      // The token was revoked or expired early: refresh once, then give up.
      refreshed = true;
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      beatportLogout();
      throw new BeatportError(401, "Beatport refused the request. Log in to Beatport again.");
    }
    if (res.status === 429) {
      nextRequestAt = Date.now() + 30_000 * (attempt + 1);
      continue;
    }
    if (!res.ok) throw new BeatportError(502, `Beatport request failed (${res.status}).`);
    return (await res.json()) as T;
  }
  throw new BeatportError(429, "Beatport kept saying 'too many requests'. Try again later.");
}

/**
 * Look one track up: by ISRC first (an exact recording code that Spotify and
 * Beatport both carry), then by artist + title. Null when Beatport has no match.
 */
export async function beatportLookup(track: TrackForBeatport): Promise<BeatportHit | null> {
  if (track.isrc) {
    const byIsrc = await beatportGet<{ results?: BeatportTrack[] }>("/catalog/tracks/", { isrc: track.isrc, per_page: "10" });
    const hit = pickBeatportTrack(byIsrc.results ?? [], track, true);
    if (hit) return hit;
  }
  const artist = track.artists[0] ?? "";
  const title = normalizeTitle(track.name);
  if (!artist || !title) return null;
  const found = await beatportGet<{ tracks?: BeatportTrack[] }>("/catalog/search/", {
    q: `${artist} ${title}`,
    type: "tracks",
    per_page: "20",
  });
  return pickBeatportTrack(found.tracks ?? [], track, false);
}
