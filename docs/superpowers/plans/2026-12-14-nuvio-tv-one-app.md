# Nuvio on the TV Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the touch app (`app/`) the Nuvio app for the iPad and a Hisense VIDAA TV: remote-driven TV mode, playback that works in VIDAA's browser, and Play on TV from the iPad.

**Architecture:** Pure logic in small Node-tested modules (`tvCore.js`, `playbackCore.js`, `castCore.js`, worker exports); thin browser glue (`tv.js`, `services/cast.js`, player changes). Play on TV goes through a new Durable Object in the existing `nuvio-sync` worker.

**Tech Stack:** Vanilla ES modules, no build step for `app/`; Node 22 `node:test`; Cloudflare Workers + Durable Objects (wrangler 4); hls.js 1.7.3 (already in node_modules).

**Spec:** `docs/superpowers/specs/2026-12-14-nuvio-tv-one-app-design.md`

## Global Constraints

- Runs in Chrome 100+ (VIDAA) and iPad Safari. No syntax or API newer than Chrome 100 in code that runs on the TV without a fallback.
- The iPad's behaviour, offline downloads and storage keys are unchanged; TV-only code does nothing unless `isTvMode()` is true.
- No new npm dependencies. hls.js is vendored from `node_modules/hls.js/dist/hls.min.mjs` with its license.
- CI = `npm run lint:touch`, `npx prettier --check app/js relay scripts/touch`, `npm run test:touch`. All must pass.
- Comments and UI copy in plain English, the repo's tone (short sentences, no jargon in UI text).
- Tests go in `scripts/touch/*.test.mjs` (picked up by `npm run test:touch`).
- Don't touch the repo-root TV app (`js/`, `index.html`, `boot-guard.js`).

## Review Focus

- Focus trapped behind an open sheet: arrows must stay inside the top sheet; Back closes it (tested in tvCore pick + tv.js scope).
- Typing in Search on the TV: arrows and Backspace inside a text input must edit text, not move focus or go back (keyAction returns null for Backspace/Left/Right while typing).
- A cast item sent while no TV is open must not play an hour later: items expire after 120 s (castCore test).
- One TV must not replay the same item on every poll (taken-by-device test).
- A stream link with a debrid key must never appear in logs or error answers from the worker (worker test asserts error bodies don't echo the URL).

---

### Task 1: tvCore (pure helpers)

**Files:**
- Create: `app/js/tvCore.js`
- Test: `scripts/touch/tvCore.test.mjs`

**Interfaces:**
- Produces:
  - `isTvMode(): boolean` — `typeof document !== "undefined" && document.documentElement.classList.contains("tv")`. The one TV-mode check every other module uses (tv.js sets the class).
  - `isTvUserAgent(ua: string): boolean` — true if ua matches `/VIDAA|Hisense|SmartTV|SMART-TV|Tizen|Web0S|webOS|HbbTV|Odin\//i` and NOT `/iPad|iPhone|Android(?!.*TV)/`.
  - `keyAction(event: {key?, keyCode?}, { typing = false } = {}): "up"|"down"|"left"|"right"|"ok"|"back"|"playpause"|"play"|"pause"|"stop"|"ff"|"rw"|null`
    Map: ArrowUp/38 up, ArrowDown/40 down, ArrowLeft/37 left, ArrowRight/39 right, Enter/13 ok; Backspace/8, Escape/27, GoBack, BrowserBack, 461, 10009 back; MediaPlayPause/179/463 playpause; MediaPlay/415 play; MediaPause/19 pause; MediaStop/413 stop; MediaFastForward/417 ff; MediaRewind/412 rw. When `typing` is true: Backspace, Left, Right and Enter return null (the text box handles them); Up/Down/Escape still map.
  - `pickNext(from: Rect, candidates: Array<{rect: Rect, id: any}>, dir: "up"|"down"|"left"|"right"): any|null` where `Rect = {left, top, right, bottom}`. Candidate must lie past `from` in `dir` (e.g. right: `c.left >= from.right - 1`... use centres: `cx > fromCx + 1`). Score = gap along `dir` (edge to edge, min 0) + 2 × distance between centres across `dir`; candidates overlapping `from` across `dir` (e.g. vertical overlap for left/right) win over non-overlapping ones. Lowest score wins; ties go to the earlier candidate. Returns the id.

- [ ] **Step 1: Write failing tests** `scripts/touch/tvCore.test.mjs`: `isTvUserAgent` true for `"Mozilla/5.0 (Linux; VIDAA/7.0(Hisense;SmartTV;65U7N;MT9618/V0000.07.00A.N0101;FHD)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Safari/537.36 Odin/120.6099.4.10"`, false for an iPad Safari UA and desktop Chrome UA; `keyAction({keyCode:8})==="back"`, `keyAction({key:"Backspace"},{typing:true})===null`, `keyAction({keyCode:463})==="playpause"`, `keyAction({keyCode:417})==="ff"`, unknown key → null; `pickNext` on a 3×2 grid of 100×150 cards (gap 20) picks the right neighbour for "right", the card below for "down", null for "left" from the first column; with a wide row above (a hero banner) "up" from any card picks the banner; overlap preference: from a card, "right" prefers a same-row card 300 px away over a card 40 px away but one row down.
- [ ] **Step 2:** `node --test scripts/touch/tvCore.test.mjs` → FAIL (module missing).
- [ ] **Step 3:** Implement `app/js/tvCore.js` with the three exports above.
- [ ] **Step 4:** Tests pass; `npx eslint app/js/tvCore.js scripts/touch/tvCore.test.mjs`; `npx prettier --check` on both.
- [ ] **Step 5:** Commit "TV mode: key map and focus picking".

### Task 2: TV mode in the app (navigation, Back, layout, setting, sign-in copy)

**Files:**
- Create: `app/js/tv.js`, `app/tv.css`, `app/tv/index.html`
- Modify: `app/index.html` (link `tv.css` after `styles.css`), `app/js/main.js` (one import + `initTvMode()` before `createTabBar()`), `app/js/viewport.js` (divide measured size by `tvZoom()`), `app/js/settings/schema.js` (TV mode row), `app/js/signin.js` (TV copy), `scripts/touch/sw-files.mjs` only if it needs to list new files (check it scans the folder).
- Test: `scripts/touch/tvCore.test.mjs` (add zoom test)

**Interfaces:**
- Consumes: Task 1 exports.
- Produces (from `app/js/tv.js`):
  - re-exports `isTvMode` from `tvCore.js`
  - `initTvMode(): void` — reads pref `"tv.mode"` (`"auto"` default | `"on"` | `"off"`); a `?tv=1` / `?tv=0` query sets it to `"on"`/`"off"` via `setPref` and removes the query with `history.replaceState`; when on: adds `tv` class to `<html>`, sets zoom, installs the key handler, listens for route changes (`onRoute`) to focus the first focusable in `main.view` after the swap (after a `requestAnimationFrame` + 50 ms).
  - `tvZoom(): number` — 1 when not TV mode.
  - Dispatches `window` CustomEvent `"nuvio:tvkey"` with `detail: { action }` for every mapped key while the route is `play`; tv.js does no spatial navigation on the `play` route (the player handles keys).
- Produces (from `app/js/tvCore.js`): `zoomFor(width: number): number` = `width >= 1400 ? width / 1280 : 1`, rounded to 3 decimals.

- [ ] **Step 1: Failing test** in `tvCore.test.mjs`: `zoomFor(1920)===1.5`, `zoomFor(1280)===1`, `zoomFor(3840)===3`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** add `zoomFor`. **Step 4:** PASS.
- [ ] **Step 5: tv.js** — focusables = `a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])`, not `[disabled]`, with a non-empty client rect and not `visibility:hidden`; scope = the last open sheet element if one is open (find how `sheet.js` marks open sheets; add a stable class/attribute there if none), else `document.body`. Arrow → `pickNext` from the focused element's rect (or focus the first focusable if nothing is focused) → `el.focus({preventScroll:true}); el.scrollIntoView({block:"nearest", inline:"nearest"})` (horizontal rails scroll too). OK on a non-native element → `el.click()`. Back order: typing in a text box → blur it; sheet open → close the top sheet (use `sheet.js`'s close; `closeAllSheets` is acceptable if there is no per-sheet close handle); route isn't `home` → `back()` from `router.js`; on home → nothing. Always `preventDefault()` on handled keys (so Backspace never makes the browser leave the page).
- [ ] **Step 6: zoom** — when on: `document.documentElement.style.zoom = String(zoomFor(innerWidth))`, updated on `resize`. In `viewport.js`, divide the measured width/height by `tvZoom()` (import from `./tv.js`; avoid an import cycle by having `tv.js` not import `viewport.js`). Check every `vw`/`vh`/`dvh` in `app/styles.css` (46 uses): where one would come out wrong under zoom, override it in `tv.css` with `var(--app-w)`/`var(--app-h)`.
- [ ] **Step 7: tv.css** — every rule under `html.tv`: `:focus` / `:focus-visible` ring `outline: 4px solid var(--accent, #3185f5); outline-offset: 3px`, poster/card focus `transform: scale(1.06)` with a short transition, `cursor: none`; hide touch-only hints (find them by their classes: swipe/long-press/drag hints, the install-to-Home-Screen prompt from `install.js`); no `:hover`-only reveals that a remote can't reach (make them show on `:focus-within`). Use only CSS Chrome 100 supports (no `:has()`, no `color-mix()` in new rules).
- [ ] **Step 8: setting** — a "TV mode" choice (Auto / On / Off, pref `tv.mode`) in the settings page closest to display/appearance; changing it reloads the page.
- [ ] **Step 9: sign-in copy** — in TV mode the sign-in sheet's hint says: "On your iPad or phone, open nuvio.tv/tv-login and enter this code." and the "Open nuvio.tv" link button is hidden (a TV browser can't approve there easily).
- [ ] **Step 10: `app/tv/index.html`** — minimal page, same CSP style, `<meta http-equiv="refresh" content="0; url=../?tv=1#/home">` plus a plain link (no inline script; CSP forbids it).
- [ ] **Step 11:** `npm run lint:touch && npx prettier --check app/js relay scripts/touch && npm run test:touch` all pass.
- [ ] **Step 12:** Commit "TV mode: remote navigation, Back key, TV layout and setting".

### Task 3: Playback in VIDAA's browser

**Files:**
- Create: `app/js/playbackCore.js`, `app/vendor/hls.min.mjs` (copied), `app/vendor/hls.LICENSE.txt` (from `node_modules/hls.js/LICENSE`)
- Modify: `app/js/screens/player.js` (load path + remote keys), `app/js/streamlist.js` (TV source preference), `app/vendor/README.md`
- Test: `scripts/touch/playbackCore.test.mjs`

**Interfaces:**
- Consumes: `isTvMode()` from `app/js/tvCore.js` (Task 1), `"nuvio:tvkey"` events (fired by Task 2's tv.js, built in parallel; the player only listens).
- Produces (from `playbackCore.js`):
  - `looksHls(url: string): boolean` — `/\.m3u8(\?|#|$)|\/hls\//i`.
  - `playMethod({ url, mkv, canNativeHls, hasMse }): "native"|"hlsjs"|"remux"` — mkv → `"remux"`; HLS and not `canNativeHls` and `hasMse` → `"hlsjs"`; else `"native"`.
  - `tvPenalty(stream): number` — 2 for Dolby Vision (`/\b(DV|DoVi|Dolby ?Vision)\b/i` in title/name/description/filename), 1 for AV1 (`/\bAV1\b/i`), else 0.

- [ ] **Step 1: Failing tests**: `playMethod({url:"https://x/a.m3u8", mkv:false, canNativeHls:false, hasMse:true})==="hlsjs"`; same with `canNativeHls:true` → `"native"`; `mkv:true` → `"remux"`; HLS with no MSE → `"native"`; `looksHls("https://h/hls/abc")` true, `looksHls("https://h/a.mp4")` false; `tvPenalty({title:"4K DV HDR"})===2`, `tvPenalty({name:"AV1 1080p"})===1`, `tvPenalty({title:"1080p x264"})===0`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: player** — in `loadSource`, when `playMethod(...)` is `"hlsjs"` (`canNativeHls = !!video.canPlayType("application/vnd.apple.mpegurl")`, `hasMse = !!(window.MediaSource || window.ManagedMediaSource)`), `await import("../../vendor/hls.min.mjs")`, create `new Hls({ enableWorker: true })`, `loadSource(url)`, `attachMedia(video)`, start at `startAt`, destroy it on source change and on close, and map fatal hls errors into the player's existing can't-play flow (`cantPlay`/`stuckActions`). Playback Info shows "hls.js" as the engine. The iPad path is unchanged (Safari reports native HLS).
- [ ] **Step 6: remote keys in the player** — listen for `"nuvio:tvkey"` (only fired in TV mode): ok/playpause → toggle play (when the controls are hidden; when a control is focused, ok clicks it); play/pause → play/pause; left/right and rw/ff → seek −10/+10 s while no control is focused; up/down → show controls and move focus among the control buttons (simple: up focuses the first toolbar button, down returns to "video" mode and hides them after the existing auto-hide); stop/back → close the player the same way its own close button does (and back first closes an open panel). Keep the existing keyboard handler for the iPad.
- [ ] **Step 7: source pick** — where `autoPick` chooses among playable streams, when `isTvMode()` (from `tvCore.js`) is true stable-sort the playable list by `tvPenalty` (lower first) before choosing, so a non-DV/non-AV1 source wins if one exists; bingeGroup preference stays first.
- [ ] **Step 8:** copy hls.js, add its license and a README entry (version 1.7.3, `dist/hls.min.mjs`, Apache-2.0, loaded only for HLS without native support). Check `scripts/touch/sw-files.mjs` still works (the file is precached; acceptable).
- [ ] **Step 9:** CI commands pass. **Step 10:** Commit "Play HLS with hls.js where the browser can't, remote keys in the player".

### Task 4: Play on TV — worker

**Files:**
- Modify: `relay/sync-worker.js`, `relay/wrangler.sync.toml`, `.github/workflows/deploy-sync.yml`
- Test: `scripts/touch/castWorker.test.mjs`

**Interfaces:**
- Produces (exported from `relay/sync-worker.js`):
  - `cleanCast(body): { item } | { error }` — body `{ profile: 1..50, device: /^[A-Za-z0-9_-]{8,96}$/, name?: string≤40, playback: object, startAt?: number ≥0 ≤ 86400 }`. `playback` whitelisted to: `url` (must match `/^https?:\/\//`, ≤ 4000 chars), `name`≤200, `type`≤20, `id`≤200, `videoId`≤200, `season`, `episode` (integers ≤ 10000), `poster` (https only ≤ 400), `streamTitle`≤300, `addonName`≤100, `bingeGroup`≤200, `filename`≤300. Missing/invalid url → error "Nothing to play.".
  - `castSend(room, item, now): room` — room shape `{ v: 1, items: [{ id, at, from, profile, startAt, playback, taken: [] }], tvs: { [device]: { at, name } } }`. Keeps the newest 5 items, drops items older than 120 000 ms. `id` = `${now}-${random}`.
  - `castPoll(room, { device, profile, name }, now): { room, item: object|null }` — records `tvs[device] = { at: now, name }` (keep 8 newest), returns the newest item that is ≤ 120 000 ms old, same `profile`, `from !== device`, and not in its `taken`; adds `device` to its `taken`.
  - `tvSeenWithin(room, now, ms = 15000): boolean`.
  - `export class CastRoom { constructor(state, env); async fetch(request) }` — holds the room in `state.storage` (key `"room"`); `POST /send` and `POST /poll` with the already-checked JSON; returns JSON. Plain class (no `cloudflare:workers` import) so Node can import the file.
- Routes in the default `fetch`: `POST /cast/send` and `POST /cast/poll` — same origin check, CORS, token check via `userOf` as `/sync`; separate per-IP brake of 60/min for `/cast/*`; then `env.CAST.idFromName(user)` → stub `fetch`. `/cast/send` answers `{ ok: true, tv: boolean }`; `/cast/poll` answers `{ item: { id, startAt, playback } | null }`. Error bodies never include the request body.
- `wrangler.sync.toml`: `[[durable_objects.bindings]] name = "CAST" class_name = "CastRoom"` and `[[migrations]] tag = "v1" new_sqlite_classes = ["CastRoom"]`.
- `deploy-sync.yml`: add `relay/sync-worker.js` already in paths; extend "Check the live worker" with: a made-up token on `POST /cast/poll` → 401.

- [ ] **Step 1: Failing tests** `castWorker.test.mjs`: cleanCast rejects `javascript:` url and missing playback, strips unknown fields; castSend then castPoll by another device returns the item, a second poll by the same device returns null, a poll by a third device still gets it; poll at `now + 121000` → null; poll from the sending device → null; different profile → null; `tvSeenWithin` true right after a poll, false 16 s later; worker `fetch` with a foreign Origin on `/cast/poll` → 403; with a bad JSON body → 400 whose text doesn't contain the posted URL (mock `env.STORE` not needed; mock `fetch` of the auth server like the existing relay tests do, or test before auth). 
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS (+ existing `relayWorkers`/`companionSync` tests still pass).
- [ ] **Step 5:** `npx --yes wrangler@4 deploy --dry-run --config wrangler.sync.toml --outdir /tmp/wdry` in `relay/` succeeds (it validates config and bundling without an account) — if wrangler can't be fetched in the sandbox, note it and move on.
- [ ] **Step 6:** CI commands pass. **Step 7:** Commit "Play on TV: cast room in the sync worker".

### Task 5: Play on TV — app

**Files:**
- Create: `app/js/castCore.js`, `app/js/services/cast.js`
- Modify: `app/js/main.js` (one import + `startCastReceiver()` in `runLaunchTasks`), `app/js/screens/streams.js` (Play on TV per source), `app/js/screens/player.js` (toolbar button + `startAt` from the playback object)
- Test: `scripts/touch/cast.test.mjs`

**Interfaces:**
- Consumes: Task 4 routes; `isTvMode()` from `tvCore.js` (Task 1); `account()`, `accessToken()`, `renewAccessToken()`, `clientId()`, `CLOUD_PREFIX` from `services/nuvioAccount.js`; `startPlayback()` from `screens/streams.js`; `toast()` from `sheet.js`.
- Produces:
  - `castCore.js`: `castPayload(playback, { startAt }): object` — picks the whitelisted fields of Task 4 (`filename` from `playback.stream?.behaviorHints?.filename`), omits undefined; `canCast(playback): boolean` — false when `playback.offlineId` or no http(s) url; `profileIndex(profileId): number` (same rule as companionSync's `indexOf`; move that helper here and import it in companionSync).
  - `services/cast.js`: `castAvailable(): boolean` (signed in, not TV mode, profile is a Nuvio account profile); `sendToTv(playback, { startAt = 0 } = {}): Promise<{ ok: boolean, tv: boolean, error?: string }>`; `startCastReceiver(): void` — only when `isTvMode()` and signed in; polls `POST /cast/poll` every 3000 ms while `document.visibilityState === "visible"` and the route isn't mid-sign-in; on an item: `toast("Playing from your iPad")` and `startPlayback({ ...item.playback, startAt: item.startAt })`; backs off to 30 s after 3 failures in a row; stops on sign-out.
  - URL base: `https://nuvio-sync.nuvio-ff2c9472.workers.dev` (same worker as companionSync's `SYNC_URL`; share one constant).
- Player: when `playback.startAt > 0`, start there instead of the saved progress. Toolbar "Play on TV" (TV icon if the icon set has one, else "cast"/"airplay"-like; else text) when `castAvailable() && canCast(playback)`: sends with `startAt = video.currentTime`, pauses the iPad video, toasts "Sent to your TV" or, when `tv` is false, "Sent. Open Nuvio on your TV to play it." Errors toast "Couldn't reach your TV. Try again."
- Streams list: a small "Play on TV" button on each playable source row when `castAvailable()`, sending `startAt` from saved progress for that video if any.

- [ ] **Step 1: Failing tests** `cast.test.mjs`: `castPayload` keeps url/name/season/episode/poster/filename and drops `stream`, `profileId`, unknown keys; `canCast({offlineId:"x", url:"https://a"})===false`; `canCast({url:"blob:..."})===false`; `canCast({url:"https://a/b.mkv"})===true`; `profileIndex` matches companionSync's behaviour for `"nuvio-2"` (with the cloud prefix rule) and a local id.
- [ ] **Step 2:** FAIL. **Step 3:** implement `castCore.js` and refactor companionSync to use `profileIndex` (its tests still pass). **Step 4:** PASS.
- [ ] **Step 5:** implement `services/cast.js`, wire `startCastReceiver()` into `runLaunchTasks` in `main.js`, add the streams-list and player buttons and `startAt`.
- [ ] **Step 6:** CI commands pass. **Step 7:** Commit "Play on TV from the iPad".

### Task 6: Integration and release

- [ ] Merge the task branches into `tv-one-app`, resolve conflicts, run all CI commands.
- [ ] Final whole-branch review (subagent), fix findings.
- [ ] Open the PR (repo template), wait for checks, merge, then confirm: the Pages deploy finished, `https://kai122.github.io/kai122-NuvioWeb/app/tv/` serves the redirect, and the sync-worker deploy's live checks passed (`/cast/poll` → 401 for a made-up token).
