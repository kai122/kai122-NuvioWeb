# Nuvio on the TV: one app for every screen

Date: 2026-12-14. Asked for by kai on 13 December 2026.

## The problem

kai watches Nuvio on an iPad through the touch app (`app/`, served at
`https://kai122.github.io/kai122-NuvioWeb/app/` as a Home Screen web app). The
living-room TV is a 2025 Hisense (FIFA World Cup edition, 4K) running VIDAA OS.
VIDAA is not Android: no app installs, no ADB. It has a built-in web browser,
and that is the only way in. Nuvio used to open on the TV and has stopped
working there; how it was opened before isn't recorded.

kai wants:

1. Nuvio on the TV, opened from the browser (pinned to the home screen if
   possible), looking the same as on the iPad.
2. The TV and iPad "linked": same account, same Library, Continue Watching
   and progress.
3. "Anything I play here, I can play there": start a stream on the iPad and
   have it play on the TV.

## Approaches considered

1. **Fix the original TV app** (repo root, built for Samsung Tizen and LG
   webOS). It is remote-first already, but it targets TV runtimes, not the
   VIDAA browser, it looks nothing like the iPad app kai uses daily, and
   every feature added to the iPad app (downloads, smart Library, stats, AI
   picks) would have to be built twice.
2. **One app that works everywhere** (chosen by kai). The touch app becomes the
   app for every screen. On a TV it switches to a remote-driven mode; the
   screens, data and features are the same code.

We picked 2: one codebase, the look kai already likes, and the account sync,
companion sync and player work carry over for free.

## What VIDAA's browser is (research)

- Chromium-based ("Odin" engine). Recent VIDAA models report Chrome 111 to
  120 (`... Chrome/120.0.6099.230 Odin/120 ...`); older ones Chrome 100.
  The user agent contains `VIDAA` (2020+) or `Hisense` (older). Target:
  **Chrome 100 and newer**.
- Remote keys (VIDAA web app guide): Back = keyCode **8** (Backspace), OK =
  **13**, arrows **37-40**, Play **415**, Pause **19**, Play/Pause **463**,
  Stop **413**, Fast forward **417**, Rewind **412**. Exit is not sent to
  pages.
- Media: MP4 (H.264/H.265, AAC/MP3) and WebM play natively; MSE is
  available. HLS is listed for the platform player, but the browser's
  `<video>` can't be relied on for it (Chromium doesn't play HLS natively),
  so HLS goes through **hls.js** on MSE. MKV is not a supported container:
  MKV goes through the existing in-app repackager (Mediabunny to MP4 on MSE,
  `app/js/remux.js`). Dolby Vision in MP4 is reported to crash some VIDAA
  browsers; AV1 is not on every model.
- Home screen: there is no "add to home" in the browser. Some models have a
  hidden page, `hisense://debug`, that installs a web address as a home-screen
  app (name, icon URL, app URL). It doesn't exist on every model. That is a
  setting on kai's TV, so we only give kai the steps; we don't do it.

## Design

### TV mode

- `app/js/tvCore.js` (pure, Node-tested): user-agent check, remote key
  mapping, and the geometric "next focus" pick.
- `app/js/tv.js`: decides TV mode, puts `class="tv"` on `<html>`, runs
  spatial navigation and the Back key.
- TV mode is on when the setting **Settings > Display > TV mode** is On, or
  it is Auto (the default) and the user agent looks like a TV (`VIDAA`,
  `Hisense`, `SmartTV`, `Tizen`, `Web0S`, `HbbTV`, `Odin/`). Opening the app
  with `?tv=1` sets it to On (kept on that device), `?tv=0` to Off.
- Short link for the TV: `app/tv/` redirects to `app/?tv=1#/home`.
- Spatial navigation: arrows move focus to the nearest visible focusable
  element in that direction, inside the top open sheet if there is one.
  Focus is always visible (a thick accent ring; posters grow slightly). The
  focused element is scrolled into view. OK clicks it. Back closes a sheet,
  then leaves a text box, then goes back a page; on Home it does nothing.
  After every page change the first focusable element on the page gets focus.
- Layout: the iPad layout scaled up, not a new design. At 1920 px wide and
  larger the page is drawn at an iPad-like 1280 px width and scaled (CSS
  `zoom` on `<html>`, factor `innerWidth / 1280`), so it looks like the iPad
  app filling the TV. `viewport.js` reports the size divided by the zoom so
  fixed bars still land in the right place. Touch-only affordances (swipe
  hints, long-press tips) are hidden in TV mode.

### Playback on VIDAA

- `app/js/playbackCore.js` (pure, Node-tested) decides how a source plays:
  `"native"`, `"hlsjs"` or `"remux"`, from the link and what the browser can
  do.
- HLS without native support plays through vendored hls.js 1.7.3
  (`app/vendor/hls.min.mjs`, Apache-2.0), loaded only when needed. The iPad,
  which plays HLS natively, never loads it.
- MKV keeps using the repackager; it already falls back to `MediaSource`
  where `ManagedMediaSource` is missing.
- On a TV the automatic source pick prefers sources without Dolby Vision and
  AV1 when an alternative exists.
- Remote in the player: OK and Play/Pause toggle play, Left/Right and
  Rewind/Fast forward seek 10 s, Up/Down show the controls and move between
  them, Stop and Back close the player.

### Same account

The TV signs in with the existing Nuvio code sign-in (a code on screen,
approved on nuvio.tv from the iPad or phone); in TV mode the sheet says to
approve it on another device. After that the existing account sync and
companion sync keep Library, Continue Watching, progress and stats in step.
No new sync is needed.

### Play on TV

- The `nuvio-sync` worker gets a Durable Object, `CastRoom`, one per Nuvio
  account (keyed by the account's user id, which the worker already checks).
  KV can't be used: its reads are cached for up to 60 s, and "a few seconds"
  is the goal.
- `POST /cast/send` from the iPad stores one item: the stream (link, title,
  show, episode, poster, add-on), the position to start from and the sending
  device. Items expire after 120 s.
- `POST /cast/poll` from a TV marks that device as a TV seen now and returns
  the newest item it hasn't taken. A TV polls every 3 s while Nuvio is open
  and visible in TV mode and signed in.
- The send answer says whether a TV polled in the last 15 s, so the iPad can
  say "Sent to your TV" or "Open Nuvio on your TV first".
- On the iPad (not in TV mode), "Play on TV" appears in the player's toolbar
  (sends the current position, then pauses the iPad) and next to each source
  in the source list. Downloaded (offline) videos can't be sent.
- The stored item holds the stream link, which can contain a debrid key. It
  stays in kai's own Cloudflare account, only for the same Nuvio account,
  for at most 120 s, and is deleted once a TV takes it.
- Deploy: the existing "Deploy sync worker" workflow deploys it on merge
  (Durable Objects on the free plan need SQLite-backed classes: migration
  `new_sqlite_classes = ["CastRoom"]`). The workflow's live check also checks
  that `/cast/poll` refuses a made-up sign-in.

### What stays the same

- The iPad app works as now, offline downloads included. Nothing in TV mode
  runs unless TV mode is on.
- The original TV app at the repo root is untouched. Only once kai confirms
  the new one works on the TV do we point the main link at it, and we ask kai
  first.

## Testing

- Node tests (`npm run test:touch`) for `tvCore.js`, `playbackCore.js`, the
  cast logic in the worker and in the app, and the source pick.
- Lint and Prettier as in the "Touch app checks" workflow.
- No headless browser can be downloaded in the build sandbox, so the TV
  layout can't be screenshotted here. kai checks it on the TV.

## What kai tries on the TV

1. Open the Hisense browser and go to
   `https://kai122.github.io/kai122-NuvioWeb/app/tv/`.
2. Pick or sign in to the Nuvio profile (approve the code on the iPad).
3. Move with the arrows, OK to open, Back to go back.
4. Play something on the TV. Then on the iPad, play something and press Play
   on TV while Nuvio is open on the TV.
5. Optional: pin it to the home screen with `hisense://debug` if the TV has
   that page.
