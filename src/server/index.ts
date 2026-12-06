import fs from "node:fs";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { parseKey } from "../shared/music";
import type { PlaylistView, StatusView } from "../shared/types";
import { beatportLogin, beatportLogout, beatportUser } from "./beatport";
import { config, discogsAuthorization } from "./config";
import { db, deleteSourceData, editTags, getTrackViews, libraryTrackIds, playlistTrackIds, setTrackAttrs } from "./db";
import { lookupProgress, startLookup } from "./lookup";
import { ollamaStatus } from "./ollama";
import { extractFromScreenshots } from "./screenshots";
import { createSet, deleteSet, getSet, listSets, pushGroup, pushSet, updateSet } from "./sets";
import {
  buildLoginUrl,
  currentUser,
  handleCallback,
  hasPlaybackScopes,
  logout,
  playerToken,
  playTracks,
  refreshPlaylists,
  searchTracks,
  SpotifyError,
  syncPlaylist,
} from "./spotify";

/**
 * The local HTTP server. It listens on 127.0.0.1 only, so nothing on your
 * network can reach it, and exposes:
 *   /auth/*  Spotify login (PKCE) and logout
 *   /api/*   JSON endpoints used by the React UI
 * In production mode it also serves the built UI from dist/web.
 */
const app = express();

/**
 * Only answer requests addressed to this computer by name. Listening on
 * 127.0.0.1 already keeps other machines out; this also stops "DNS rebinding",
 * where a web page you visit points its own domain at 127.0.0.1 to read local
 * services. That matters now that /api/player/token hands out a Spotify token.
 */
app.use((req, res, next) => {
  if (["127.0.0.1", "localhost", "[::1]", "::1"].includes(req.hostname)) return next();
  res.status(403).json({ error: `Unexpected Host header "${req.hostname}".` });
});

app.use(express.json({ limit: "60mb" })); // screenshots are sent as base64 JSON

/** Small helper: 400 with a readable message when a request body is malformed. */
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const err = new Error(result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    (err as Error & { status?: number }).status = 400;
    throw err;
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

app.get("/auth/login", (req, res) => {
  // Return to wherever the UI is served from (5173 in dev, 8888 in production),
  // but only to a loopback address, so this can't be abused as an open redirect.
  const requested = String(req.query.return ?? "");
  const returnTo = /^http:\/\/(127\.0\.0\.1|\[::1\]):\d+\/?$/.test(requested) ? requested : "/";
  res.redirect(buildLoginUrl(returnTo));
});

app.get("/auth/callback", async (req, res) => {
  if (req.query.error) {
    res.status(400).send(`Spotify login was cancelled or failed: ${String(req.query.error)}. <a href="/">Back</a>`);
    return;
  }
  const returnTo = await handleCallback(String(req.query.code ?? ""), String(req.query.state ?? ""));
  // Fetch the playlist list right away so the UI isn't empty after login.
  await refreshPlaylists().catch(() => undefined);
  res.redirect(returnTo);
});

app.post("/auth/logout", (_req, res) => {
  logout();
  res.json({ ok: true });
});

app.get("/api/status", async (_req, res) => {
  const user = currentUser();
  const status: StatusView = {
    loggedIn: Boolean(user),
    user,
    spotifyConfigured: Boolean(config.spotifyClientId),
    redirectUri: config.spotifyRedirectUri,
    getSongBpmConfigured: Boolean(config.getSongBpmApiKey),
    discogsConfigured: Boolean(discogsAuthorization()),
    claudeConfigured: config.hasAnthropicKey || fs.existsSync(path.join(process.env.HOME ?? "", ".config/anthropic")),
    ollama: await ollamaStatus(),
    playbackScopes: Boolean(user) && hasPlaybackScopes(),
    beatport: beatportUser(),
  };
  res.json(status);
});

// ---------------------------------------------------------------------------
// Beatport (optional, read-only; see beatport.ts)
// ---------------------------------------------------------------------------

/**
 * Log in to Beatport. The password goes to Beatport in this one request and
 * is never written anywhere: not to the database, not to the log.
 */
app.post("/api/beatport/login", async (req, res) => {
  const body = parse(z.object({ username: z.string().trim().min(1).max(200), password: z.string().min(1).max(200) }), req.body);
  res.json(await beatportLogin(body.username, body.password));
});

/** Forget the Beatport tokens; with ?deleteData=1 also everything Beatport supplied (BPM, keys, tags, matches). */
app.post("/api/beatport/logout", (req, res) => {
  beatportLogout();
  if (req.query.deleteData === "1") deleteSourceData("beatport");
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Playlists & tracks
// ---------------------------------------------------------------------------

function playlistViews(): PlaylistView[] {
  const rows = db
    .prepare(
      `SELECT p.*,
         (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS synced_count,
         (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id AND
            EXISTS (SELECT 1 FROM track_attrs a WHERE a.track_id = pt.track_id AND a.bpm IS NOT NULL) AND
            EXISTS (SELECT 1 FROM track_attrs a WHERE a.track_id = pt.track_id AND a.key IS NOT NULL)) AS analyzed_count
       FROM playlists p ORDER BY p.sort_order, p.name`,
    )
    .all() as unknown as {
    id: string;
    name: string;
    owner_name: string;
    image_url: string | null;
    track_count: number;
    readable: number;
    synced_at: string | null;
    synced_count: number;
    analyzed_count: number;
  }[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    ownerName: r.owner_name,
    imageUrl: r.image_url,
    trackCount: r.track_count,
    readable: Boolean(r.readable),
    syncedCount: r.synced_at ? r.synced_count : null,
    syncedAt: r.synced_at,
    analyzedCount: r.analyzed_count,
  }));
}

app.get("/api/playlists", (_req, res) => {
  res.json(playlistViews());
});

app.post("/api/playlists/refresh", async (_req, res) => {
  await refreshPlaylists();
  res.json(playlistViews());
});

app.post("/api/playlists/:id/sync", async (req, res) => {
  const count = await syncPlaylist(req.params.id);
  res.json({ count });
});

/** Tracks of one playlist (?playlist=ID), or the whole synced library. */
app.get("/api/tracks", (req, res) => {
  const playlist = typeof req.query.playlist === "string" ? req.query.playlist : "";
  res.json(getTrackViews(playlist ? playlistTrackIds(playlist) : libraryTrackIds()));
});

app.get("/api/search", async (req, res) => {
  const q = String(req.query.q ?? "").trim();
  if (!q) {
    res.json([]);
    return;
  }
  res.json(getTrackViews(await searchTracks(q)));
});

/** Manual override of BPM/key/energy. Send null to clear a field. */
app.put("/api/tracks/:id/attrs", (req, res) => {
  const body = parse(
    z.object({
      bpm: z.number().positive().max(400).nullable(),
      key: z.string().nullable(),
      energy: z.number().min(1).max(10).nullable(),
    }),
    req.body,
  );
  const key = body.key ? parseKey(body.key) : null;
  if (body.key && !key) {
    res.status(400).json({ error: `Couldn't understand key "${body.key}". Try e.g. 8A, Am or F# minor.` });
    return;
  }
  setTrackAttrs(req.params.id, "manual", { bpm: body.bpm, key, energy: body.energy });
  res.json(getTrackViews([req.params.id])[0] ?? null);
});

/**
 * Edit a track's tags: add your own, remove any (yours are deleted, Discogs
 * and Beatport ones hidden so a new lookup doesn't bring them back), or
 * restore the hidden ones.
 */
app.put("/api/tracks/:id/tags", (req, res) => {
  const tag = z.string().trim().min(1).max(40);
  const body = parse(
    z.object({
      add: z.array(tag).max(20).default([]),
      remove: z.array(tag).max(50).default([]),
      restore: z.boolean().default(false),
    }),
    req.body,
  );
  const track = getTrackViews([req.params.id])[0];
  if (!track) {
    res.status(404).json({ error: "Unknown track." });
    return;
  }
  editTags(track.id, body);
  res.json(getTrackViews([track.id])[0]);
});

// ---------------------------------------------------------------------------
// Lookups: BPM/key (ReccoBeats → GetSongBPM), tags (Discogs), and Beatport
// (only for tracks in sets and sublists; lookup.ts enforces that)
// ---------------------------------------------------------------------------

app.post("/api/lookup", (req, res) => {
  const body = parse(
    z.object({
      playlistId: z.string().optional(),
      trackIds: z.array(z.string()).optional(),
      retryMisses: z.boolean().default(false),
      what: z.enum(["attrs", "tags", "beatport"]).default("attrs"),
    }),
    req.body,
  );
  const ids = body.trackIds ?? (body.playlistId ? playlistTrackIds(body.playlistId) : libraryTrackIds());
  startLookup(ids, body.retryMisses, body.what);
  res.json(lookupProgress());
});

app.get("/api/lookup/status", (_req, res) => {
  res.json(lookupProgress());
});

// ---------------------------------------------------------------------------
// Mix-mode screenshots
// ---------------------------------------------------------------------------

app.post("/api/screenshots/extract", async (req, res) => {
  const body = parse(
    z.object({
      playlistId: z.string().nullable(),
      reader: z.enum(["claude", "ollama"]).default("claude"),
      images: z
        .array(z.object({ mediaType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]), data: z.string() }))
        .min(1)
        .max(10),
    }),
    req.body,
  );
  const candidates = getTrackViews(body.playlistId ? playlistTrackIds(body.playlistId) : []);
  res.json(await extractFromScreenshots(body.images, candidates, body.reader));
});

app.post("/api/screenshots/apply", (req, res) => {
  const body = parse(
    z.object({
      rows: z.array(z.object({ trackId: z.string(), bpm: z.number().positive().nullable(), key: z.string().nullable() })),
    }),
    req.body,
  );
  for (const r of body.rows) {
    setTrackAttrs(r.trackId, "screenshot", { bpm: r.bpm, key: parseKey(r.key), energy: null });
  }
  res.json({ saved: body.rows.length });
});

// ---------------------------------------------------------------------------
// Sets
// ---------------------------------------------------------------------------

app.get("/api/sets", (_req, res) => {
  res.json(listSets());
});

app.post("/api/sets", (req, res) => {
  const body = parse(z.object({ name: z.string().min(1), trackIds: z.array(z.string()).optional() }), req.body);
  res.json(createSet(body.name, body.trackIds));
});

app.get("/api/sets/:id", (req, res) => {
  const set = getSet(Number(req.params.id));
  if (!set) res.status(404).json({ error: "Set not found" });
  else res.json(set);
});

app.put("/api/sets/:id", (req, res) => {
  const body = parse(
    z.object({
      name: z.string().min(1).optional(),
      description: z.string().optional(),
      trackIds: z.array(z.string()).optional(),
      sectionIds: z.array(z.string().nullable()).optional(),
      groups: z
        .array(
          z.object({
            id: z.string().min(1).max(64),
            kind: z.enum(["sublist", "section"]),
            name: z.string().max(200),
            collapsed: z.boolean(),
            trackIds: z.array(z.string()),
          }),
        )
        .optional(),
    }),
    req.body,
  );
  const set = updateSet(Number(req.params.id), body);
  if (!set) res.status(404).json({ error: "Set not found" });
  else res.json(set);
});

app.delete("/api/sets/:id", (req, res) => {
  deleteSet(Number(req.params.id));
  res.json({ ok: true });
});

app.post("/api/sets/:id/groups/:groupId/push", async (req, res) => {
  res.json(await pushGroup(Number(req.params.id), String(req.params.groupId)));
});

app.post("/api/sets/:id/push", async (req, res) => {
  res.json(await pushSet(Number(req.params.id)));
});

// ---------------------------------------------------------------------------
// Playback (Web Playback SDK in the browser; see src/web/player.tsx)
// ---------------------------------------------------------------------------

app.get("/api/player/token", async (_req, res) => {
  if (!hasPlaybackScopes()) {
    res.status(403).json({ error: "This Spotify login doesn't include playback. Log out and log in again." });
    return;
  }
  res.json(await playerToken());
});

app.post("/api/player/play", async (req, res) => {
  const body = parse(
    z.object({
      deviceId: z.string().min(1),
      // Spotify documents no limit on the list length; 100 keeps requests modest
      // and is more than any set needs.
      trackIds: z.array(z.string().regex(/^[A-Za-z0-9]{22}$/)).min(1).max(100),
      positionMs: z.number().min(0).optional(),
    }),
    req.body,
  );
  await playTracks(body.deviceId, body.trackIds, body.positionMs);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Static UI (production) and error handling
// ---------------------------------------------------------------------------

if (config.isProduction && fs.existsSync(config.webDistDir)) {
  app.use(express.static(config.webDistDir));
  app.get(/^\/(?!api|auth).*/, (_req, res) => res.sendFile(path.join(config.webDistDir, "index.html")));
}

// Express 5 forwards errors thrown in async handlers here automatically.
app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
  const status = err instanceof SpotifyError ? err.status : (err.status ?? 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message });
});

app.listen(config.port, "127.0.0.1", () => {
  const url = config.isProduction ? `http://127.0.0.1:${config.port}` : "http://127.0.0.1:5173";
  console.log(`Setline server on http://127.0.0.1:${config.port}. Open ${url} in your browser.`);
  if (!config.spotifyClientId) console.warn("⚠  SPOTIFY_CLIENT_ID is missing: copy .env.example to .env and fill it in.");
});
