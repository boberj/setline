# Setline

*Plan the line of your set.*

A local web app for building DJ sets from your Spotify playlists. It shows the
BPM, musical key (in Camelot notation) and energy of every track. It also rates
how well each track mixes into the next, suggests what to play next, and saves
finished sets back to Spotify as playlists.

It runs entirely on your computer. A small TypeScript server talks to Spotify
and stores everything in a local SQLite file, and you use the app in your
browser at `http://127.0.0.1:5173`.

## Why BPM and key need special handling

Spotify stopped giving new apps BPM, key and energy data in November 2024. Its
`audio-features` endpoint was closed and has not been replaced. The app
therefore gathers these values from up to five sources and keeps each source's
values separately. When sources disagree, the first one in this order wins:

| Priority | Source | Tag | How it gets the data |
|---|---|---|---|
| 1 | **Mix-mode screenshots** | S | Spotify's Mix mode shows BPM and key while you edit transitions. You screenshot it, and a vision model reads the values: Claude (Anthropic's API) or a free local model in Ollama. You review every row before saving. |
| 2 | **Manual edits** | M | Click a BPM or key cell in the library and type a value. For energy, hover the meter (the bars light up to the one under the pointer) and click to set it; click your value again to clear it. |
| 3 | **Beatport** | B | Optional, with your own Beatport login (setup step 4c). Looked up by ISRC, or by artist, title and version, for the tracks in your sets and sublists only. Also provides genre and sub-genre tags. |
| 4 | **ReccoBeats** | R | A free service with no key needed, looked up by exact Spotify track ID. It also provides energy. |
| 5 | **GetSongBPM** | G | An optional free service, looked up by artist and title. It is only used for tracks still missing data. |

Hover over a value to see what every source says. A ⚠ next to a title means the
sources disagree, for example one says 124 BPM and another says 62 (half-time).

## Features

- **Library:** browse one playlist, Liked Songs, everything you've synced, or a
  Spotify search. Filter by text, BPM range (optionally counting half and double
  time), "mixes with" a key or the selected set track, energy range, or missing
  data. Sort by any column.
- **Selecting several tracks:** the library uses the usual Windows-style
  selection. Click selects one track, Ctrl+click (Cmd on a Mac) adds or removes
  one, Shift+click selects a range, and Ctrl+A selects everything. With the
  keyboard: arrow keys move, Shift+arrows extend the selection, Ctrl+Space
  toggles, Home/End and Page Up/Down jump, and Esc clears. **Enter** or
  **+ Add N to set** adds the selection in the order shown.
  **+ Add whole playlist to set** adds every track of the current playlist in
  playlist order. If no set exists yet, it creates one named after the
  playlist. Both bulk adds skip tracks that are already used, in the set or
  one of its sublists. The library dims used tracks, and **hide tracks in set
  or sublists** hides them.
- **Drag and drop into the set:** drag library tracks onto the set panel. A
  blue line shows where they'll be inserted (dropping below the last track,
  or anywhere else on the panel, adds them at the end). As in Windows Explorer,
  dragging a selected track carries the whole selection, and dragging an
  unselected track carries just that one. A multi-track drag skips tracks
  already used (in the set or a sublist); a single track is added even if it's there.
- **Add to…:** a library row's **+** opens a menu, like Spotify's: the set,
  each sublist, and **New sublist**. A tick marks the lists that already have
  the track; click an unticked list to add it there (at the end of a sublist,
  or after the selected track in the set), or a ticked one to take it out
  again. The menu stays open so you can tick several; Esc, **Done** or a click
  elsewhere closes it. **New sublist** starts a list with the track and puts
  you in its name field. Once a track is in the set or a sublist, its **+**
  turns into a green ✓. Tracks in sublists have the same ✓ button, so you can
  copy a track to the set or another list, or take it out of its list,
  without dragging.
- **Set builder:** add tracks with the **+** menu, Enter or a drag from the library.
  Set tracks use the same click, Ctrl+click and Shift+click selection as the
  library. Reorder by dragging a track from anywhere on its row; dragging a
  selected track moves the whole selection. From the keyboard, **Alt+↑/↓**
  moves the selected tracks one step, Ctrl+A selects all and Esc clears.
  Double-click a set track to play it. New tracks go in after the selected set
  track. Between every pair of tracks the app shows a verdict:
  - **Smooth:** same key, or a neighbour on the Camelot wheel, at a similar tempo.
  - **Workable:** an energy-boost key change, a diagonal move, or a bigger tempo jump.
  - **Rough:** the keys clash, or the tempo change is too big.

  Energy and BPM curves chart the shape of the set.
- **Suggest next:** click a track in the set to see tracks that follow it
  well, from the library (tracks not yet in the set or a sublist) and from
  the sublists (tracks not in the set, labelled with their list's name). Untick
  **Library** or **Sublists** to leave one out; the choice is remembered. **+**
  inserts a suggestion after the selected track; one from a sublist moves out
  of that list into the set, as dragging it would. You can steer the ranking
  with an energy plan: build up, hold steady, or cool down.
- **Harmonic sort:** keeps your opening track and reorders the rest for the
  smoothest flow. It can be undone. It's turned off while the set has sections, because it
  would have to break them up.
- **Sublists:** side lists for tracks you've taken out of the set:
  alternatives, maybes, a closing run. They're saved with the set. With the
  library open, the right side is split halfway down: the set on top, the
  **Sublists** area below. Press **Hide library** (top bar) for more room: the
  set then takes the left half of the screen and the sublists the right half.
  The choice is remembered.
  - **Resize the panels:** drag the border between two panels (the library and
    the set, or the set and the sublists). You can also focus a border with Tab
    and use the arrow keys (Shift for bigger steps). Double-click a border to
    reset it. The sizes are kept in the browser, separately for the layout with
    the library shown and the one with it hidden.
  - **Create a list:** drag one or more set tracks onto **+ New sublist**. They
    leave the set and start a new, unnamed list whose name field is ready for
    typing. Clicking the button makes an empty list.
  - **From the library:** drag library tracks into a list, or onto
    **+ New sublist** to start one. As with the set, a multi-track drag skips
    tracks the list already has.
  - **Move tracks:** drag tracks from the set into any list, between lists, or
    back into the set. A move never copies: tracks always leave where they
    were. Drag a list by its header (⠿) to reorder the lists.
  - **Push a list:** **⇡ Push** saves the list as its own Spotify playlist,
    named "<set name> – <list name>", and **⇡ Update** refreshes it later. A
    list must have a name and at least one track first.
  - **Delete a list:** an empty list goes at once. A list with tracks asks
    whether to move them back to the end of the set or delete them too (they
    stay in your library either way).
  - **Sections:** drag a list by its header into the set and it becomes a
    section, a named block of tracks inside the set. Drag the section's header
    to move it as one block, press ▾ to collapse it to one line, **Ungroup** to
    turn its tracks into plain set tracks, or drag it back to the Sublists area
    to make it a list again. Tracks dropped between two tracks of a section
    join it. Sections are part of the set: they're played and pushed with it,
    and don't get a playlist of their own.

  With the library hidden, Suggest next is left out to make room for the lists.
- **Playback in the browser** (Spotify's Web Playback SDK, Premium only):
  press **▶** on a set track (or double-click it) to play the set from there;
  on the track that's already playing it pauses or resumes. **⏭** carries on
  through the set. **▶** on a library row (or a double-click on it) plays the list shown from that row.
  Hover a set track and press **▶ Preview mix** on its transition line to hear
  the last 30 seconds of the previous track run into it. The player bar at the
  bottom has pause, skip, seek and volume, and the playing track is
  highlighted in both lists. Setline also shows up as a device called
  "Setline" in Spotify's device menu, and your keyboard's media keys work.
- **Genre/style tags:** **🏷 Find tags** fetches tags from Discogs for the
  tracks shown (it needs Discogs credentials; see setup step 4b). Discogs describes
  releases, not single tracks, so Setline searches for a release with a track
  of that title by that artist and uses the release's styles (or its broad
  genre if it has no styles). It prefers the artist's own record over a
  "Various Artists" compilation and the original over a reissue. Discogs
  allows about one request a second, so a big library takes a while: 600
  tracks take roughly 10–20 minutes. Tracks already looked up are skipped
  next time.
  - **Editing:** click a track's Tags cell. Type a tag and press Enter (or a
    comma) to add your own; your tags sit alongside the Discogs ones, which
    are outlined while yours are filled. Press × on any tag to delete it, or
    **Delete all N looked-up tags** to clear a bad match in one go. A deleted
    Discogs (or Beatport) tag stays deleted when tags are looked up again, and **Restore**
    brings it back. The editor also links the Discogs release it matched, so
    you can check a doubtful one.
  - **Using them:** the **Tag** filter shows the tracks with one tag, and the
    text filter searches tags too. Set and sublist rows show the first tags.
- **Beatport (optional, read-only):** once you've logged in to Beatport (the
  **B Beatport** button in the top bar; see setup step 4c), the set panel has
  **B Look up on Beatport**. It fetches BPM, key, genre and sub-genre for the
  tracks in the set and its sublists. A track is matched by its ISRC (a code
  for the exact recording that Spotify and Beatport both carry) when it has
  one, otherwise by artist and title, picking the version whose length matches
  Spotify's (so an Extended Mix isn't mistaken for the Radio Edit). Values
  from Beatport are marked **B**; its genres appear as dashed tag chips that
  you can delete like Discogs ones, and the tag editor links the matched
  Beatport track. Each track is looked up once; **Retry the ones Beatport
  didn't have** asks again for the misses.
- **Push to Spotify:** saves the set as a private playlist, or updates the one
  pushed earlier. Open it in Spotify, turn on Mix, and fine-tune the
  transitions there.

## Requirements

- **Node.js 22.13 or newer.** The app uses Node's built-in SQLite module, so no
  native packages need compiling. Check your version with `node --version`.
- **A Spotify Premium account.** Since February 2026 Spotify requires the owner
  of a developer app to have Premium.
- *Optional:* for screenshot import, either an Anthropic account (Claude) or
  [Ollama](https://ollama.com) with a vision model. Also optional: a GetSongBPM
  API key.

## Setup

### 1. Create a Spotify app

1. Go to <https://developer.spotify.com/dashboard> and log in.
2. Click **Create app**. Any name and description will do.
3. Under **Redirect URIs**, add exactly:

   ```
   http://127.0.0.1:8888/auth/callback
   ```

   Spotify does not accept `localhost`, so use `127.0.0.1` everywhere.
4. Under **Which API/SDKs are you planning to use?**, tick **Web API** and
   **Web Playback SDK**, then save. (On an existing app, add Web Playback SDK
   under **Settings → Edit**.)
5. Open the app's **Settings** and copy the **Client ID**. You don't need the
   client secret: the app logs in with the PKCE flow, which works without one.

### 2. Configure and install

Copy the example settings file:

```bash
cp .env.example .env
```

Open `.env` and paste your Client ID after `SPOTIFY_CLIENT_ID=`. Then install
the dependencies:

```bash
npm install
```

### 3. Optional: screenshot import (Claude)

Choose one of these two ways to give the app access to Claude:

- Run the following command once. It opens a browser sign-in, and the app
  picks up the stored login automatically, with no key to copy:

  ```bash
  ant auth login
  ```

- Or create an API key at <https://platform.claude.com> and put it in `.env` as
  `ANTHROPIC_API_KEY=`.

Each screenshot costs roughly one or two US cents. The app uses the
`claude-opus-5-5` model with automatic server-side fallback. If the model ever
declines a request, the API retries it on a fallback model.

If you also use Claude Code: when it warns that its own `/login` is expiring or
has ended, run `/login` again before carrying on. Otherwise Claude Code can
switch to the `ant auth login` credentials without asking, and its usage is
then billed to that Console account.

### 3b. Optional: screenshot import with Ollama (free, local)

Instead of Claude, screenshots can be read by a vision model running on your
own computer through [Ollama](https://ollama.com). It costs nothing, and the
screenshots never leave your machine. The trade-offs: it's slower (seconds to
minutes per screenshot, depending on your hardware) and makes more mistakes,
so check the review table before saving.

1. Install Ollama from <https://ollama.com/download> and start it.
2. Download the recommended model. **Qwen3-VL** is currently the strongest
   open model Ollama offers for reading text in screenshots, and the
   *instruct* variant suits this kind of literal extraction:

   ```bash
   ollama pull qwen3-vl:8b-instruct
   ```

   It needs about 8 GB of free RAM, or a GPU with at least 8 GB of memory to
   run quickly. On a machine with 8 GB in total, use the smaller model instead,
   and set `OLLAMA_MODEL=qwen3-vl:4b-instruct` in `.env`:

   ```bash
   ollama pull qwen3-vl:4b-instruct
   ```

3. On the **Screenshot import** page, choose **Ollama on this computer**.

`OLLAMA_URL` and `OLLAMA_MODEL` in `.env` change where Ollama runs and which
model is used. Any Ollama model with vision support will work.

### 4. Optional: GetSongBPM fallback

Register for a free key at <https://getsongbpm.com/api> and put it in `.env` as
`GETSONGBPM_API_KEY=`. Their terms ask for a visible link back to them; the
app's footer shows one whenever the key is set.

### 4b. Optional: genre/style tags from Discogs

Discogs files releases under specific styles such as Deep House, Tech House or
Breaks, which is what **🏷 Find tags** fetches. It needs Discogs credentials (a
free account is enough). Log in to Discogs, open
<https://www.discogs.com/settings/developers>, and either:

- **Create an application** (recommended): give it a name such as "Setline"
  and a one-line description, leave both URLs empty, accept the API terms, and
  press **Create application**. Copy its **Consumer Key** and **Consumer
  Secret** into `.env` as `DISCOGS_KEY=` and `DISCOGS_SECRET=`. Setline only
  searches the public catalogue, so it never asks you to authorize the app.
- **Or generate a personal access token** and put it in `.env` as
  `DISCOGS_TOKEN=`.

Both give the same access and rate limit. Restart the server afterwards.

### 4c. Optional: Beatport, with your own login

Beatport has no public API: its API is for partners. Setline can still read
its catalogue with your own Beatport account (a free one is enough), the way
Beatport's own API documentation page does. Press **B Beatport** in the top
bar, read the notes, and log in. Nothing goes in `.env`.

What it does and doesn't do:

- **Read-only.** It only reads catalogue entries (BPM, key, genre). It never
  touches your account, playlists, cart or purchases.
- **Light.** It only looks up tracks in your sets and sublists (the server
  enforces this), each once, one request every two seconds. No crawling.
- **Your password isn't stored.** The local server passes it to Beatport once
  to log in and forgets it. Only Beatport's access and refresh tokens are kept,
  in `data/dj.sqlite`, like the Spotify tokens. They're refreshed as needed;
  if that fails you're asked to log in again.
- **Easy to switch off.** Open the same button and press **Log out and switch
  off**. Tick **Also delete the BPM, keys and tags Beatport supplied** to remove
  everything Beatport provided as well.

**The risk:** Beatport's terms don't invite apps like this to use its API, and
Beatport could object or limit your account. The login also depends on how
Beatport's docs page works today; if Beatport changes it, logging in stops
working until Setline is updated.

### 5. Run it

```bash
npm run dev
```

Open <http://127.0.0.1:5173> and click **Log in with Spotify**.

To run a single optimized server instead, on port 8888, build once and then
start it:

```bash
npm run build
```

```bash
npm start
```

In that mode, open <http://127.0.0.1:8888>.

## Typical workflow

1. **Set builder → playlist menu:** pick a playlist and press **⇣ Sync tracks**.
2. Press **♫ Find BPM/key** to fill in data from ReccoBeats, then GetSongBPM,
   and **🏷 Find tags** for genre/style tags from Discogs.
3. For tracks still missing data, or to use Spotify's own analysis: open the
   playlist in Spotify, turn on **Mix**, and screenshot the transition editor.
   Then go to **Screenshot import**, pick the same playlist, and paste or drop
   the screenshots. Review the rows and save.
4. Build the set. Add tracks, drag them into order, use **Suggest next** and
   **Harmonic sort**, and watch the transition verdicts and curves. Listen to
   the risky transitions with **▶ Preview mix**.
   To compare alternatives, hide the library and park tracks in sublists, then
   drag back the ones you want, or drop a whole list into the set as a section.
5. Press **⇡ Push to Spotify**, then open the playlist in Spotify and mix.

## Limits that come from Spotify, not the app

- **Development Mode reads only your own playlists.** For playlists you only
  follow, including Spotify's editorial and algorithmic ones, the app gets the
  name but not the tracks. These are listed as "not readable". Workaround: in
  Spotify, select all the tracks and add them to a new playlist of your own.
- **Search returns at most 10 results** per query in Development Mode.
- **Development Mode quotas are per developer account**, shared across all your
  apps. Large syncs can hit them; the app waits when Spotify says so, or tells
  you to try later.
- Spotify's audio can't be loaded into DJ software, and the Web Playback SDK
  plays one track after another, without beatmatching or crossfades. Setline
  is for planning and listening; for real transitions, push the set and use
  Mix mode in Spotify.
- **Playback needs a browser with DRM support** (Chrome, Edge, Firefox or
  Safari). Spotify's SDK terms also rule out commercial use without their
  approval; personal use is fine.

## Project layout

```
src/shared/music.ts       Camelot parsing, key/BPM compatibility, suggestions, harmonic sort
src/shared/types.ts       JSON shapes shared by server and browser
src/server/index.ts       Express routes (/auth/*, /api/*)
src/server/spotify.ts     PKCE login, token refresh, playlist sync, push to Spotify
src/server/lookup.ts      Background lookups: ReccoBeats + GetSongBPM, Discogs tags, and Beatport
src/server/discogs.ts     Discogs search and picking the release whose styles become tags
src/server/beatport.ts    Optional Beatport login (tokens only, never the password) and paced catalogue reads
src/server/beatportMatch.ts  Matching Beatport tracks to Spotify ones; reading BPM, key and genre
src/server/screenshots.ts Screenshot reading: shared prompt, Claude reader, track matching
src/server/ollama.ts      Screenshot reading with a local Ollama model
src/server/db.ts          SQLite schema and the source-priority logic
src/server/sets.ts        Set storage and pushing
src/web/                  React UI (Library, SetPanel, Sublists, Tags, Beatport, ScreenshotImport, CurveChart, PlayerBar)
src/web/setModel.ts       The set, its sublists and sections as data, and every edit (pure functions)
src/web/useRowDrag.ts     Pointer dragging for set rows, sublist rows and whole lists/sections
src/web/rowSelection.ts   Click/Ctrl/Shift selection for the set and the sublists
src/web/player.tsx        Web Playback SDK wrapper: device, play/pause/seek, current track
test/music.test.ts        Unit tests for the music logic
test/setModel.test.ts     Unit tests for moving tracks, lists and sections
test/discogs.test.ts      Unit tests for choosing a Discogs release
test/beatport.test.ts     Unit tests for matching Beatport tracks
```

Your data lives in `data/dj.sqlite`. Back it up to keep your manual edits and
sets. Delete it to start over.

Other useful commands:

```bash
npm test
```

```bash
npm run typecheck
```

## Troubleshooting

- **"INVALID_CLIENT: Invalid redirect URI".** The redirect URI in the Spotify
  dashboard must match `SPOTIFY_REDIRECT_URI` in `.env` exactly, including the
  `http://`, the port and the path.
- **The login works but nothing loads.** Open the app at `127.0.0.1`, not
  `localhost`.
- **"Active premium subscription required for the owner of the app".** The
  Spotify account that created the developer app needs Premium.
- **"Log in again to enable playback".** Playback needs two permissions
  (`streaming`, `user-modify-playback-state`) that logins from before
  playback existed don't have. Press the button; you won't lose any data.
- **The player bar says the player script couldn't load.** An ad or tracker
  blocker may be blocking `sdk.scdn.co`; allow it for `127.0.0.1`.
- **"This browser can't play Spotify audio".** The browser lacks the Widevine
  DRM module. Some Chromium builds and privacy browsers ship without it, or
  have it switched off (in Brave: Settings → Extensions → Widevine).
- **Playback stopped or moved to another device.** Spotify plays on one device
  at a time. Starting music on your phone takes over from Setline; press ▶ in
  Setline to take it back.
- **An `ExperimentalWarning: SQLite` line at startup** is harmless. Node marks
  its built-in SQLite module as experimental.
