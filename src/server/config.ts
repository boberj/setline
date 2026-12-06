import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Configuration comes from environment variables, which we load from a `.env`
 * file in the project root if one exists (Node 22 can do this natively, so no
 * `dotenv` dependency is needed). See `.env.example` for what each value means.
 */
export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

try {
  process.loadEnvFile(path.join(ROOT_DIR, ".env"));
} catch {
  // No .env file: fall back to whatever is already in the environment.
}

const env = (name: string) => process.env[name]?.trim() || "";

export const config = {
  port: Number(env("PORT") || 8888),
  spotifyClientId: env("SPOTIFY_CLIENT_ID"),
  spotifyRedirectUri: env("SPOTIFY_REDIRECT_URI") || "http://127.0.0.1:8888/auth/callback",
  getSongBpmApiKey: env("GETSONGBPM_API_KEY"),
  /**
   * Discogs credentials for genre/style tags, from https://www.discogs.com/settings/developers:
   * an application's consumer key + secret, or a personal access token.
   * Either works for searching the catalogue (same 60 requests/minute).
   */
  discogsKey: env("DISCOGS_KEY"),
  discogsSecret: env("DISCOGS_SECRET"),
  discogsToken: env("DISCOGS_TOKEN"),
  /**
   * Beatport's API address. Only changed by the tests, which point it at a
   * fake Beatport on this computer; there is no reason to set it otherwise.
   */
  beatportApiUrl: (env("BEATPORT_API_URL") || "https://api.beatport.com/v4").replace(/\/+$/, ""),
  /** The Anthropic SDK reads the key itself; we only use this to show status in the UI. */
  hasAnthropicKey: Boolean(env("ANTHROPIC_API_KEY") || env("ANTHROPIC_AUTH_TOKEN") || env("ANTHROPIC_PROFILE")),
  /** Local Ollama server, for reading screenshots without the Claude API. */
  ollamaUrl: (env("OLLAMA_URL") || "http://127.0.0.1:11434").replace(/\/+$/, ""),
  ollamaModel: env("OLLAMA_MODEL") || "qwen3-vl:8b-instruct",
  isProduction: process.env.NODE_ENV === "production",
  dataDir: path.join(ROOT_DIR, "data"),
  webDistDir: path.join(ROOT_DIR, "dist", "web"),
};

/**
 * Spotify permissions we ask for at login, and why:
 * - playlist-read-private / -collaborative: list and read your playlists
 * - playlist-modify-private / -public: write finished sets back as playlists
 * - user-library-read: read your Liked Songs
 * - streaming: play audio in this browser tab with the Web Playback SDK (Premium only)
 * - user-modify-playback-state: tell Spotify what to play ("play this set from track 5")
 * - user-read-private, user-read-email: the SDK checks your account with these;
 *   Spotify's own Web Playback SDK examples request them alongside `streaming`
 *
 * Adding a scope here means existing logins lack it until you log in again;
 * the UI notices (see PLAYBACK_SCOPES) and asks you to.
 */
/**
 * The Authorization header for Discogs, or null when no credentials are set.
 * An application's key + secret is used if present, else a personal token.
 */
export function discogsAuthorization(): string | null {
  if (config.discogsKey && config.discogsSecret) return `Discogs key=${config.discogsKey}, secret=${config.discogsSecret}`;
  if (config.discogsToken) return `Discogs token=${config.discogsToken}`;
  return null;
}

export const SPOTIFY_SCOPES = [
  "playlist-read-private",
  "playlist-read-collaborative",
  "playlist-modify-private",
  "playlist-modify-public",
  "user-library-read",
  "streaming",
  "user-modify-playback-state",
  "user-read-private",
  "user-read-email",
];

/** The scopes playback needs; if the current login lacks any, the UI offers to log in again. */
export const PLAYBACK_SCOPES = ["streaming", "user-modify-playback-state"];
