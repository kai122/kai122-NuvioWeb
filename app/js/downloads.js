// Offline downloads: save a film or episode on this device and play it in
// Nuvio with no internet (a flight, the underground).
//
// Where things live (all in this app's own storage on the iPad; there's no
// server or database involved):
// - the video file: the app's private file area (Origin Private File
//   System), written by downloadWorker.js, as it came from the source. MKVs
//   are repackaged for Safari when they play, the same way as streaming;
// - the list of downloads: localStorage;
// - subtitles: the ones in your languages from your subtitle add-ons, saved
//   when the download starts (and tried again later if none could be
//   saved), plus the text subtitles built into an MKV, read out of the file
//   once it has finished (subsWorker.js);
// - posters and backgrounds: the service worker keeps a copy for offline;
// - Skip Intro / Recap / Credits times: looked up when the download starts
//   (and again later if none were found), kept in the list.
//
// Downloads run in the background of the app: they keep going on any page of
// Nuvio. iPadOS pauses a web app once you switch to another app or lock the
// screen, so then they stop, and carry on from where they got to as soon as
// Nuvio is back on screen.
import { h, icon, safeHttpUrl, fill } from "./dom.js";
import { openSheet, toast } from "./sheet.js";
import { pref } from "./prefs.js";
import { deviceLabel } from "./castCore.js";
import { fetchStreams, fetchSubtitles, fetchMeta } from "./addons.js";
import { isActionStream, choiceFor } from "./streamlist.js";
import { relayed, DEFAULT_STREAM_RELAY } from "./remux.js";
import { languageName, decodeSubtitleBytes } from "./subtitles.js";
import { fetchSkipSegments } from "./services/skip.js";
import {
  expectedBytes,
  formatBytes,
  canDownloadUrl,
  downloadId,
  nextDownloaded,
  followingEpisodes,
  sortDownloads,
  canSaveOffline,
  offlineSaveProblem,
  encodeSkip,
  decodeSkip,
  needsSkipLookup,
  absoluteEpisodeOf,
  codecHint,
  codecName,
  videoCodecOf,
  containerOf,
  deviceUnplayableCodecs,
  rankForDownload,
  downloadCandidates
} from "./downloadsCore.js";

const LIST_KEY = "nuvioTouch.downloads";
const SUB_LANG_KEY = "nuvioTouch.subtitleLanguage";
const EXTRAS_CACHE = "nuvio-downloads";
export const ART_CACHE = "nuvio-downloads-art";
const SAVE_PROGRESS_MS = 5000;
const MAX_QUIET_RETRIES = 6;

// The direct file writes (createSyncAccessHandle) only exist inside a worker,
// so they can't be checked from here: the worker reports it if they're missing.
const supported = () => canSaveOffline(globalThis);
export const downloadsSupported = supported;
export const downloadsProblem = () => offlineSaveProblem(globalThis);
const cantSave = (why) => `Can't download on this device: ${why}.`;

// Video formats this device can't play: never downloaded.
const blocked = () => deviceUnplayableCodecs();
// The format a source's listing names, when this device can't play it.
export function unplayableHint(stream) {
  const codec = codecHint(stream);
  return codec && blocked().includes(codec) ? codec : "";
}

// --- The list -------------------------------------------------------------------
let list = load();
function load() {
  try {
    const data = JSON.parse(localStorage.getItem(LIST_KEY) || "[]");
    return Array.isArray(data) ? data.filter((e) => e && e.id) : [];
  } catch (_) {
    return [];
  }
}
let lastSaved = 0;
function save() {
  lastSaved = Date.now();
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify(list));
  } catch (_) {
    /* full; the files are still there */
  }
}
function changed({ persist = true } = {}) {
  if (persist) save();
  window.dispatchEvent(new CustomEvent("nuvio:downloads"));
}

export function downloads() {
  return sortDownloads(list);
}
export function getDownload(id) {
  return list.find((e) => e.id === id) || null;
}
// The finished download of a video, if there is one.
export function downloadFor(videoId) {
  return list.find((e) => e.videoId === videoId && e.status === "done") || null;
}
function anyFor(videoId) {
  return list.find((e) => e.videoId === videoId) || null;
}
export function nextDownloadedAfter(entry) {
  return nextDownloaded(list, entry);
}

// --- Files ----------------------------------------------------------------------
async function folder() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle("downloads", { create: true });
}

// The saved video as a File (read from the iPad's storage as it plays).
export async function downloadedFile(id) {
  const dir = await folder();
  const handle = await dir.getFileHandle(`${id}.video`);
  return handle.getFile();
}

function extrasKey(id, what) {
  return new URL(`__downloads/${encodeURIComponent(id)}/${what}`, location.href).href;
}

// Subtitles saved with the download: [{ id, lang, addonName, text }].
export async function downloadedSubtitles(id) {
  try {
    const cache = await caches.open(EXTRAS_CACHE);
    const hit = await cache.match(extrasKey(id, "subtitles"));
    const data = hit ? await hit.json() : [];
    return Array.isArray(data) ? data : [];
  } catch (_) {
    return [];
  }
}

// Saved subtitles are written by two jobs (add-on ones when the download
// starts, built-in ones when it ends): one change at a time per download.
const subtitleWrites = new Map();
function updateSavedSubtitles(id, change) {
  const before = subtitleWrites.get(id) || Promise.resolve();
  const run = before.then(async () => {
    const cache = await caches.open(EXTRAS_CACHE);
    const next = change(await downloadedSubtitles(id));
    await cache.put(
      extrasKey(id, "subtitles"),
      new Response(JSON.stringify(next), { headers: { "Content-Type": "application/json" } })
    );
    return next;
  });
  const settled = run.catch(() => {});
  subtitleWrites.set(id, settled);
  settled.then(() => {
    if (subtitleWrites.get(id) === settled) subtitleWrites.delete(id);
  });
  return run;
}

// Records which subtitle languages a download has, for the Downloads page.
function noteSubtitles(id, saved) {
  const current = getDownload(id);
  if (!current) return;
  current.subtitles = saved.length;
  current.subtitleLangs = [...new Set(saved.map((s) => languageName(s.lang)))].slice(0, 6);
  changed();
}

export async function storageInfo() {
  let usage = 0;
  let quota = 0;
  let persisted = false;
  try {
    ({ usage = 0, quota = 0 } = (await navigator.storage?.estimate?.()) || {});
  } catch (_) {
    /* unknown */
  }
  try {
    persisted = !!(await navigator.storage?.persisted?.());
  } catch (_) {
    /* unknown */
  }
  const used = list.reduce((sum, e) => sum + (Number(e.received) || 0), 0);
  return { used, free: Math.max(0, quota - usage), quota, persisted };
}

// Ask iPadOS to keep this app's storage when space runs low. Safari tends to
// say yes for Home Screen apps.
async function askToKeep() {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch (_) {
    /* best effort */
  }
}

// --- Keeping the screen on while downloading -------------------------------------
let wakeLock = null;
async function holdScreen(on) {
  try {
    if (on && !wakeLock && document.visibilityState === "visible" && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => (wakeLock = null), { once: true });
    } else if (!on && wakeLock) {
      const lock = wakeLock;
      wakeLock = null;
      await lock.release();
    }
  } catch (_) {
    wakeLock = null;
  }
}

// --- The worker and the queue ----------------------------------------------------
let worker = null;
let active = null; // id being downloaded
let stopReason = null; // "pause" | "delete" while a stop is on its way
let retryTimer = null;
let lastProgressSave = 0;
let resolving = false;
let lastActivity = 0; // last time the worker reported anything

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./downloadWorker.js", import.meta.url), { type: "module" });
  worker.addEventListener("message", (event) => onWorkerMessage(event.data || {}));
  worker.addEventListener("error", () => {
    // The worker itself failed to start: report it on the current download.
    const entry = getDownload(active);
    active = null;
    worker = null;
    if (entry) {
      Object.assign(entry, { status: "failed", error: "Downloads couldn't start on this device." });
      changed();
    }
  });
  return worker;
}

function streamRelayUrl(url) {
  if (!pref("pb.streamRelay", true)) return "";
  return relayed(url, pref("pb.streamRelayUrl", "") || DEFAULT_STREAM_RELAY);
}

function onWorkerMessage(message) {
  lastActivity = Date.now();
  const entry = getDownload(message.id);
  if (message.type === "progress") {
    if (!entry) return;
    const grew = message.received > (entry.received || 0);
    entry.received = message.received;
    if (message.total) entry.total = message.total;
    if (message.via) entry.via = message.via;
    if (grew) entry.quietRetries = 0;
    const now = Date.now();
    const persist = now - lastProgressSave > SAVE_PROGRESS_MS;
    if (persist) lastProgressSave = now;
    changed({ persist });
    return;
  }
  active = null;
  const reason = stopReason;
  stopReason = null;
  if (entry) {
    if (message.type === "done") {
      Object.assign(entry, {
        status: "done",
        received: message.total,
        total: message.total,
        container: message.container || entry.container || "",
        videoCodec: message.codec || "",
        unplayable: message.codec && blocked().includes(message.codec) ? message.codec : "",
        finishedAt: Date.now(),
        error: "",
        retryAt: 0
      });
      toast(`Downloaded: ${label(entry)}`);
      readBuiltInSubtitles(entry);
      if (!entry.subtitles && navigator.onLine !== false) saveAddonSubtitles(entry);
    } else if (message.type === "stopped") {
      if (reason === "pause") entry.status = "paused";
    } else if (message.type === "error") {
      if (message.kind === "network" && (entry.quietRetries || 0) < MAX_QUIET_RETRIES) {
        // Dropped connection or the app was in the background: try again
        // shortly, from where it stopped.
        entry.quietRetries = (entry.quietRetries || 0) + 1;
        entry.status = "queued";
        entry.retryAt = Date.now() + Math.min(60000, 4000 * entry.quietRetries);
        entry.error = navigator.onLine === false ? "Waiting for internet…" : "Reconnecting…";
      } else if (message.kind === "codec") {
        // A format this device can't play: the file was emptied. Find
        // another version of the same episode straight away.
        findAnotherSource(entry, message.codec);
      } else {
        Object.assign(entry, { status: "failed", error: message.message, errorKind: message.kind });
        if (message.kind === "link" || message.kind === "status" || message.kind === "notvideo") {
          // A queued episode can try a different source next time.
          if (entry.autoPicked) {
            avoidSource(entry);
            entry.url = "";
          }
        }
      }
    }
    changed();
  }
  if (reason === "delete" && message.id) deleteFiles(message.id);
  pump();
}

// Remembers that this episode's current source is no good, so the next
// pick skips it (and its release group, which has the same problem).
function avoidSource(entry, { group = false } = {}) {
  if (entry.url) entry.avoid = [...new Set([...(entry.avoid || []), entry.url])].slice(-20);
  if (group && entry.bingeGroup)
    entry.avoidGroups = [...new Set([...(entry.avoidGroups || []), entry.bingeGroup])];
}

const MAX_CODEC_SKIPS = 6;
function findAnotherSource(entry, codec) {
  const group = entry.bingeGroup;
  const why = `${codecName(codec)} video won't play on this ${deviceWord()}`;
  avoidSource(entry, { group: true });
  entry.codecSkips = (entry.codecSkips || 0) + 1;
  if (entry.codecSkips > MAX_CODEC_SKIPS) {
    Object.assign(entry, {
      status: "failed",
      error: `${why}, and no other version was found. Try again later.`,
      errorKind: "codec",
      received: 0,
      total: 0
    });
    return;
  }
  resetForNewSource(entry, `${why}. Finding a version that plays…`);
  // Episodes queued from the same release group would get the same format.
  if (group) {
    for (const other of list) {
      if (other === entry || other.bingeGroup !== group || other.status === "done") continue;
      if (other.id === active || other.received > 0) continue;
      avoidSource(other, { group: true });
      Object.assign(other, { url: "", autoPicked: true });
    }
  }
  toast(`${why}. Nuvio is downloading another version instead.`);
}

function resetForNewSource(entry, error = "") {
  Object.assign(entry, {
    url: "",
    autoPicked: true,
    status: "queued",
    received: 0,
    total: 0,
    expected: 0,
    retryAt: 0,
    quietRetries: 0,
    error,
    errorKind: "",
    container: "",
    videoCodec: "",
    unplayable: "",
    finishedAt: 0
  });
  delete entry.builtInSubs;
  delete entry.pictureSubs;
}

// What to call this device in messages: "iPad", "iPhone", "phone", "tablet"
// or "computer".
export const deviceWord = () => deviceLabel(navigator.userAgent, false, navigator.maxTouchPoints);

function label(entry) {
  return entry.season != null && entry.season !== ""
    ? `${entry.name} S${entry.season} E${entry.episode}`
    : entry.name || "Video";
}

// Starts the next waiting download, if nothing is running.
async function pump() {
  clearTimeout(retryTimer);
  if (active || resolving || !supported()) return;
  const waiting = list
    .filter((e) => e.status === "queued")
    .sort((a, b) => (a.order || a.addedAt || 0) - (b.order || b.addedAt || 0));
  if (!waiting.length) {
    holdScreen(false);
    return;
  }
  const now = Date.now();
  const entry = waiting.find((e) => !(e.retryAt > now));
  if (!entry) {
    const soonest = Math.min(...waiting.map((e) => e.retryAt));
    retryTimer = setTimeout(pump, Math.max(1000, soonest - now));
    return;
  }
  if (!entry.url) {
    // An episode queued with "and the next ones": choose its source now, so
    // the link is fresh when the download begins.
    resolving = true;
    entry.error = "Finding a source…";
    changed({ persist: false });
    let result = null;
    try {
      result = await pickSource(entry);
    } finally {
      resolving = false;
    }
    if (getDownload(entry.id) && entry.status === "queued") {
      if (result?.choice) {
        const { choice } = result;
        Object.assign(entry, {
          url: choice.url,
          streamTitle: choice.streamTitle,
          addonName: choice.addonName,
          bingeGroup: choice.bingeGroup || entry.bingeGroup || "",
          expected: expectedBytes(choice.stream) || entry.expected || 0,
          autoPicked: true,
          error: ""
        });
      } else if (result?.offline && (entry.quietRetries || 0) < MAX_QUIET_RETRIES) {
        entry.quietRetries = (entry.quietRetries || 0) + 1;
        entry.retryAt = Date.now() + 15000;
        entry.error = "Waiting for internet…";
      } else {
        const what = entry.season != null && entry.season !== "" ? "episode" : "film";
        Object.assign(entry, {
          status: "failed",
          error: result?.any
            ? `No source that plays on this ${deviceWord()} was found for this ${what}.`
            : `No source that can be downloaded was found for this ${what}.`
        });
      }
      changed();
    }
    if (!entry.url || entry.status !== "queued" || !getDownload(entry.id)) return pump();
  }
  start(entry);
}

function start(entry) {
  active = entry.id;
  lastActivity = Date.now();
  Object.assign(entry, { status: "downloading", error: "", retryAt: 0 });
  changed();
  holdScreen(true);
  askToKeep();
  if (!entry.extrasSaved) saveExtras(entry);
  getWorker().postMessage({
    type: "start",
    id: entry.id,
    urls: [entry.url, streamRelayUrl(entry.url)].filter(Boolean),
    block: blocked()
  });
}

// After iPadOS has paused the app, a download's connection can hang without
// ever failing. If the worker has gone quiet for longer than `limit`, start a
// fresh worker, which carries on from the bytes already saved.
function restartIfStuck(limit) {
  if (!active || document.visibilityState !== "visible") return;
  if (Date.now() - lastActivity < limit) return;
  const id = active;
  const reason = stopReason;
  worker?.terminate();
  worker = null;
  active = null;
  stopReason = null;
  const entry = getDownload(id);
  if (reason === "delete") deleteFiles(id);
  else if (reason === "pause" && entry) entry.status = "paused";
  else if (entry && entry.status === "downloading") {
    Object.assign(entry, { status: "queued", retryAt: 0, error: "Reconnecting…" });
  }
  changed();
  pump();
}

// Source for an episode queued without one: the smallest 1080p file that
// plays on this device (see rankForDownload), the episode's own release
// group first among files of the same size. Skips sources already turned
// down for this episode and formats this device can't play.
async function pickSource(entry) {
  const groups = [];
  await fetchStreams(entry.type, entry.videoId, (g) => groups.push(g)).catch(() => {});
  const all = groups
    .flatMap((g) => (g.streams || []).map((stream) => ({ stream, addon: g.addon })))
    .filter(
      ({ stream }) =>
        safeHttpUrl(stream.url) && !isActionStream(stream) && canDownloadUrl(stream.url)
    );
  const candidates = downloadCandidates(all, {
    blocked: blocked(),
    avoid: entry.avoid || [],
    avoidGroups: entry.avoidGroups || []
  });
  const pick = rankForDownload(candidates, { bingeGroup: entry.bingeGroup })[0];
  // Every add-on failed to answer: most likely no internet right now.
  const offline = !groups.length || groups.every((g) => g.error);
  return { choice: pick ? choiceFor(pick) : null, offline, any: all.length };
}

// Subtitles in your languages, and the artwork, saved for offline.
function saveExtras(entry) {
  entry.extrasSaved = true;
  save();
  saveArtwork(entry).catch(() => {});
  saveAddonSubtitles(entry);
  saveSkipTimes(entry);
}

// --- Skip Intro times ------------------------------------------------------------
// The player asks online services for when the intro, recap and credits
// are. With no internet it can't, so each download keeps its own copy.
const SKIP_RETRY_MS = 6 * 60 * 60 * 1000;
const skipRunning = new Set();
async function saveSkipTimes(entry) {
  if (!pref("pb.skipIntro", true) || navigator.onLine === false) return;
  if (skipRunning.has(entry.id)) return;
  skipRunning.add(entry.id);
  try {
    let absoluteEpisode = 0;
    if (entry.type === "series" && entry.metaId) {
      const meta = await fetchMeta("series", entry.metaId).catch(() => null);
      absoluteEpisode = absoluteEpisodeOf(meta?.videos, entry.videoId);
    }
    const found = await fetchSkipSegments(
      {
        type: entry.type,
        metaId: entry.metaId,
        videoId: entry.videoId,
        season: entry.season,
        episode: entry.episode
      },
      { absoluteEpisode }
    ).catch(() => []);
    const current = getDownload(entry.id);
    if (!current) return;
    // A failed lookup and "nothing known" look the same: keep any times
    // found before, and try again later.
    if (found.length || !Array.isArray(current.skip)) current.skip = encodeSkip(found);
    current.skipAt = Date.now();
    save();
  } finally {
    skipRunning.delete(entry.id);
  }
}

// Downloads made before skip times were saved (or with none found yet)
// get them now, one at a time, whenever the app is online.
let skipCatchUp = null;
function catchUpSkipTimes() {
  if (skipCatchUp || navigator.onLine === false || !pref("pb.skipIntro", true)) return;
  skipCatchUp = (async () => {
    const now = Date.now();
    for (const entry of list.filter((e) => needsSkipLookup(e, now, SKIP_RETRY_MS))) {
      if (navigator.onLine === false) break;
      await saveSkipTimes(entry).catch(() => {});
    }
  })().finally(() => {
    skipCatchUp = null;
  });
}

// The saved times for a download, in the player's form (end may be Infinity).
export function savedSkipTimes(id) {
  return decodeSkip(getDownload(id)?.skip);
}

// The player found times online while playing a download: keep them.
export function rememberSkipTimes(id, found) {
  const entry = getDownload(id);
  if (!entry || !Array.isArray(found) || !found.length) return;
  const next = encodeSkip(found);
  if (JSON.stringify(next) === JSON.stringify(entry.skip)) return;
  entry.skip = next;
  entry.skipAt = Date.now();
  save();
}

function wantedLanguages() {
  const wanted = [pref("subs.lang", ""), pref("subs.lang2", "")].filter(Boolean);
  try {
    const last = JSON.parse(localStorage.getItem(SUB_LANG_KEY) || "null")?.lang;
    if (last) wanted.push(last);
  } catch (_) {
    /* ignore */
  }
  if (!wanted.length) wanted.push("eng");
  return [...new Set(wanted.map(languageName))];
}

// Subtitles from your subtitle add-ons, in your languages (two per language).
// Returns how many were saved.
const addonSubsRunning = new Set();
async function saveAddonSubtitles(entry) {
  if (addonSubsRunning.has(entry.id)) return 0;
  addonSubsRunning.add(entry.id);
  entry.addonSubsAt = Date.now();
  try {
    const all = await fetchSubtitles(entry.type, entry.videoId);
    const fetched = [];
    for (const name of wantedLanguages()) {
      const matches = all.filter((s) => languageName(s.lang) === name && safeHttpUrl(s.url));
      let kept = 0;
      for (const sub of matches.slice(0, 4)) {
        if (kept >= 2) break;
        try {
          const response = await fetch(safeHttpUrl(sub.url));
          if (!response.ok) continue;
          const text = await decodeSubtitleBytes(await response.arrayBuffer(), sub.lang);
          if (!text || text.length < 50) continue;
          fetched.push({
            id: `dl-${fetched.length}`,
            lang: sub.lang,
            addonName: `${sub.addonName || "Subtitles"} (saved)`,
            text
          });
          kept += 1;
        } catch (_) {
          /* try the next one */
        }
      }
    }
    if (!fetched.length) return 0;
    const saved = await updateSavedSubtitles(entry.id, (old) => [
      ...old.filter((s) => !String(s.id).startsWith("dl-")),
      ...fetched
    ]);
    noteSubtitles(entry.id, saved);
    return fetched.length;
  } catch (_) {
    return 0; /* subtitles are a bonus; the video still downloads */
  } finally {
    addonSubsRunning.delete(entry.id);
  }
}

// --- Subtitles built into the file -------------------------------------------------
let subsWorker = null;
const builtInWaiting = new Set();
function getSubsWorker() {
  if (subsWorker) return subsWorker;
  subsWorker = new Worker(new URL("./subsWorker.js", import.meta.url), { type: "module" });
  subsWorker.addEventListener("message", (event) => onBuiltInSubtitles(event.data || {}));
  subsWorker.addEventListener("error", () => {
    // Couldn't start here: mark what was waiting as looked at, so it isn't
    // retried on every launch.
    for (const id of builtInWaiting) {
      const entry = getDownload(id);
      if (entry) entry.builtInSubs = 0;
    }
    builtInWaiting.clear();
    subsWorker = null;
    changed();
  });
  return subsWorker;
}

function readBuiltInSubtitles(entry) {
  if (!entry || entry.status !== "done" || builtInWaiting.has(entry.id)) return;
  if (entry.container && entry.container !== "mkv") return;
  builtInWaiting.add(entry.id);
  getSubsWorker().postMessage({ type: "extract", id: entry.id });
}

async function onBuiltInSubtitles(message) {
  builtInWaiting.delete(message.id);
  const entry = getDownload(message.id);
  if (!entry) return;
  if (message.type === "subs-error") {
    entry.builtInSubs = 0;
    changed();
    return;
  }
  const tracks = Array.isArray(message.tracks) ? message.tracks : [];
  entry.builtInSubs = tracks.length;
  entry.pictureSubs = Number(message.skipped) || 0;
  if (!tracks.length) {
    changed();
    return;
  }
  try {
    const saved = await updateSavedSubtitles(entry.id, (old) => [
      ...old.filter((s) => !String(s.id).startsWith("emb-")),
      ...tracks.map((t, i) => ({
        id: `emb-${i}`,
        lang: t.lang || "und",
        addonName: t.name ? `Built-in · ${t.name}` : "Built-in",
        forced: !!t.forced,
        text: t.text
      }))
    ]);
    noteSubtitles(entry.id, saved);
  } catch (_) {
    changed();
  }
}

// Downloads that finished before these were saved (or when no add-on
// subtitles could be found) get them now, a few at a time.
const ADDON_SUBS_RETRY_MS = 6 * 60 * 60 * 1000;
function catchUpSubtitles() {
  const done = list.filter((e) => e.status === "done");
  for (const entry of done) if (entry.builtInSubs === undefined) readBuiltInSubtitles(entry);
  if (navigator.onLine === false) return;
  const now = Date.now();
  done
    .filter((e) => !e.subtitles && !(now - (e.addonSubsAt || 0) < ADDON_SUBS_RETRY_MS))
    .slice(0, 3)
    .forEach((e) => saveAddonSubtitles(e));
}

// "Get subtitles again" on the Downloads page: add-on ones (online) and
// built-in ones. Resolves to the number of subtitles saved.
export async function refreshDownloadSubtitles(id) {
  const entry = getDownload(id);
  if (!entry || entry.status !== "done") return 0;
  if (entry.builtInSubs === undefined || entry.builtInSubs === 0) {
    entry.builtInSubs = undefined;
    readBuiltInSubtitles(entry);
  }
  await saveAddonSubtitles(entry);
  return (await downloadedSubtitles(id)).length;
}

async function saveArtwork(entry) {
  const cache = await caches.open(ART_CACHE);
  for (const url of [entry.poster, entry.background, entry.logo, entry.thumbnail]) {
    const safe = safeHttpUrl(url);
    if (!safe || (await cache.match(safe))) continue;
    try {
      // No-cors, the way an <img> loads it, so any image host works; the
      // service worker hands it back to the page when there's no internet.
      const response = await fetch(safe, { mode: "no-cors", credentials: "omit" });
      await cache.put(safe, response);
    } catch (_) {
      /* skip this one */
    }
  }
}

async function deleteFiles(id) {
  try {
    const dir = await folder();
    await dir.removeEntry(`${id}.video`);
  } catch (_) {
    /* already gone */
  }
  try {
    const cache = await caches.open(EXTRAS_CACHE);
    await cache.delete(extrasKey(id, "subtitles"));
  } catch (_) {
    /* ignore */
  }
}

async function dropUnusedArtwork(removed) {
  try {
    const inUse = new Set(
      list.flatMap((e) => [e.poster, e.background, e.logo, e.thumbnail]).filter(Boolean)
    );
    const cache = await caches.open(ART_CACHE);
    for (const url of [removed.poster, removed.background, removed.logo, removed.thumbnail]) {
      if (url && !inUse.has(url)) await cache.delete(safeHttpUrl(url));
    }
  } catch (_) {
    /* ignore */
  }
}

// --- Actions --------------------------------------------------------------------
function entryFrom(context, choice = {}) {
  return {
    id: downloadId(context.videoId),
    videoId: context.videoId,
    metaId: context.metaId,
    type: context.type || "movie",
    name: context.name || "",
    season: context.season ?? null,
    episode: context.episode ?? null,
    episodeTitle: context.episodeTitle || "",
    year: context.year || "",
    poster: context.poster || "",
    background: context.background || "",
    logo: context.logo || "",
    thumbnail: context.thumbnail || "",
    description: context.description || "",
    runtime: context.runtime || "",
    url: choice.url || "",
    streamTitle: choice.streamTitle || "",
    addonName: choice.addonName || context.addonName || "",
    bingeGroup: choice.bingeGroup || context.bingeGroup || "",
    expected: expectedBytes(choice.stream) || 0,
    received: 0,
    total: 0,
    status: "queued",
    addedAt: Date.now(),
    order: Date.now() + list.length / 1000,
    error: ""
  };
}

export function queueDownload(context, choice) {
  if (!supported()) {
    toast(cantSave(downloadsProblem()));
    return null;
  }
  if (choice && !canDownloadUrl(choice.url)) {
    toast("This source is a live stream playlist and can't be downloaded. Pick another.");
    return null;
  }
  const codec = choice?.stream ? unplayableHint(choice.stream) : "";
  if (codec) {
    toast(`This source is ${codecName(codec)} video, which won't play on this ${deviceWord()}.`);
    return null;
  }
  const existing = anyFor(context.videoId);
  if (existing) {
    if (existing.status === "failed" || existing.status === "paused") resumeDownload(existing.id);
    return existing;
  }
  const entry = entryFrom(context, choice);
  list.push(entry);
  changed();
  pump();
  return entry;
}

export function pauseDownload(id) {
  const entry = getDownload(id);
  if (!entry) return;
  if (active === id) {
    stopReason = "pause";
    worker?.postMessage({ type: "stop" });
  } else {
    entry.status = "paused";
    changed();
  }
}

export function resumeDownload(id) {
  const entry = getDownload(id);
  if (!entry || entry.status === "done" || active === id) return;
  Object.assign(entry, { status: "queued", error: "", retryAt: 0, quietRetries: 0 });
  changed();
  pump();
}

export function removeDownload(id) {
  const index = list.findIndex((e) => e.id === id);
  if (index < 0) return;
  const [removed] = list.splice(index, 1);
  changed();
  dropUnusedArtwork(removed);
  if (active === id) {
    stopReason = "delete";
    worker?.postMessage({ type: "stop" }); // files go once the worker lets go
  } else {
    deleteFiles(id);
  }
}

// A finished download that won't play here (or any that should be swapped):
// its file is deleted and it downloads again from another source, the
// smallest 1080p one that plays, as soon as the app is online. Subtitles
// from add-ons and Skip Intro times are kept.
export function replaceDownload(id) {
  const entry = getDownload(id);
  if (!entry || active === id) return false;
  avoidSource(entry, { group: !!entry.unplayable });
  entry.codecSkips = 0;
  resetForNewSource(
    entry,
    navigator.onLine === false ? "Waiting for internet to download a version that plays…" : ""
  );
  deleteVideoFile(id);
  changed();
  pump();
  return true;
}

// Every finished download that won't play on this device, replaced at once.
export function replaceUnplayable() {
  const bad = list.filter((e) => e.status === "done" && e.unplayable);
  bad.forEach((e) => replaceDownload(e.id));
  return bad.length;
}

export function unplayableDownloads() {
  return list.filter((e) => e.status === "done" && e.unplayable);
}

// Downloads saved before formats were checked: read each file's start (and
// an MP4's end) once to see which video format it holds.
const HEAD_BYTES = 2 * 1024 * 1024;
const TAIL_BYTES = 32 * 1024 * 1024;
let checking = null;
export function checkSavedFormats() {
  if (checking) return checking;
  checking = (async () => {
    let touched = false;
    for (const entry of list.filter((e) => e.status === "done" && e.videoCodec === undefined)) {
      try {
        const file = await downloadedFile(entry.id);
        const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
        let codec = videoCodecOf(head);
        if (!codec && containerOf(head) === "mp4" && file.size > HEAD_BYTES) {
          const from = Math.max(HEAD_BYTES, file.size - TAIL_BYTES);
          codec = videoCodecOf(new Uint8Array(await file.slice(from).arrayBuffer()));
        }
        const current = getDownload(entry.id);
        if (!current || current.status !== "done") continue;
        current.videoCodec = codec;
        current.unplayable = codec && blocked().includes(codec) ? codec : "";
        touched = true;
      } catch (_) {
        /* file missing or unreadable: leave it */
      }
    }
    if (touched) changed();
  })().finally(() => (checking = null));
  return checking;
}

async function deleteVideoFile(id) {
  try {
    const dir = await folder();
    await dir.removeEntry(`${id}.video`);
  } catch (_) {
    /* already gone */
  }
}

// Played in the app: the player looks for this on the playback object.
export function offlinePlayback(entry) {
  return {
    type: entry.type,
    metaId: entry.metaId,
    videoId: entry.videoId,
    name: entry.name,
    poster: entry.poster,
    background: entry.background,
    logo: entry.logo,
    year: entry.year,
    description: entry.description,
    season: entry.season,
    episode: entry.episode,
    episodeTitle: entry.episodeTitle,
    thumbnail: entry.thumbnail,
    runtime: entry.runtime,
    url: entry.url,
    streamTitle: entry.streamTitle,
    addonName: entry.addonName,
    bingeGroup: entry.bingeGroup,
    offlineId: entry.id
  };
}

// --- "Download" sheet ---------------------------------------------------------------
// context: the title/episode (as for openStreams); choice: the stream picked.
export async function openDownloadSheet(context, choice) {
  if (!supported()) {
    toast(cantSave(downloadsProblem()));
    return;
  }
  try {
    await navigator.storage.getDirectory();
  } catch (error) {
    // Private Browsing, or storage switched off: say what the browser said.
    toast(cantSave(`the app's storage isn't available (${error?.name || "unknown error"})`));
    return;
  }
  if (!canDownloadUrl(choice?.url)) {
    toast("This source is a live stream playlist and can't be downloaded. Pick another.");
    return;
  }
  const existing = anyFor(context.videoId);
  if (existing?.status === "done") {
    if (existing.unplayable && replaceDownload(existing.id)) {
      toast(
        `The saved copy is ${codecName(existing.unplayable)} video, which won't play here. Downloading a version that does.`
      );
    } else toast("Already downloaded. It's in Downloads.");
    return;
  }
  const isEpisode = context.season != null && context.season !== "" && context.type === "series";
  const tapped = choice?.url ? choice : null;
  const tappedBad = tapped?.stream ? unplayableHint(tapped.stream) : "";
  const body = h(
    "div.form",
    {},
    h("p.form-hint", {}, `Finding the smallest 1080p version that plays on this ${deviceWord()}…`)
  );
  const sheet = openSheet({
    title: isEpisode
      ? `Download S${context.season} E${context.episode}`
      : `Download ${context.name || ""}`.trim(),
    content: body
  });
  const [found, info] = await Promise.all([
    pickSource({
      type: context.type,
      videoId: context.videoId,
      bingeGroup: tapped?.bingeGroup || context.bingeGroup || ""
    }).catch(() => null),
    storageInfo()
  ]);
  // The smallest 1080p version that plays; the tapped source when the
  // add-ons can't be asked again (and it plays).
  const pick = found?.choice || (tapped && !tappedBad ? tapped : null);
  if (!pick) {
    fill(
      body,
      h(
        "p.form-hint",
        {},
        tappedBad
          ? `This source is ${codecName(tappedBad)} video, which won't play on this ${deviceWord()}, and no other version was found. Try again later.`
          : "No source that can be downloaded was found for this."
      ),
      h(
        "div.form-actions",
        {},
        h("button.pill-button", { type: "button", onclick: () => sheet.close() }, "Close")
      )
    );
    return;
  }
  const sizeText = (c) => {
    const bytes = expectedBytes(c.stream);
    return bytes ? formatBytes(bytes) : "";
  };
  const pickSize = sizeText(pick);
  const confirm = (count, use = pick) => {
    sheet.close();
    const first = queueDownload(context, use);
    if (!first) return;
    // Picked by Nuvio: if its link fails, the next try picks again.
    if (use === found?.choice && first.url === use.url) first.autoPicked = true;
    if (count) queueFollowing(context, first, count);
    toast("Downloading. Carry on using Nuvio while it saves.");
  };
  const option = (text, hint, onClick) =>
    h(
      "button.option",
      { type: "button", onclick: onClick },
      h("span.option-text", {}, h("span", {}, text), hint ? h("span.option-hint", {}, hint) : null),
      icon("download", 20)
    );
  const options = isEpisode
    ? [
        option("Just this episode", "", () => confirm(0)),
        option("This and the next 2", "", () => confirm(2)),
        option("This and the next 5", "", () => confirm(5)),
        option(`Rest of season ${context.season}`, "", () => confirm("season"))
      ]
    : [option("Download", "", () => confirm(0))];
  // The source you tapped, when it plays here and isn't the one picked.
  if (tapped && !tappedBad && tapped.url !== pick.url) {
    const size = sizeText(tapped);
    options.push(
      option("Use the source I picked instead", size ? `About ${size}` : "", () =>
        confirm(0, tapped)
      )
    );
  }
  fill(
    body,
    tappedBad
      ? h(
          "p.form-hint",
          {},
          `The source you picked is ${codecName(tappedBad)} video, which won't play on this ${deviceWord()}, so Nuvio picked one that does.`
        )
      : null,
    h(
      "p.form-hint",
      {},
      [
        `Smallest 1080p version that plays here${pickSize ? `: about ${pickSize}` : ""}`,
        info.quota ? `${formatBytes(info.free)} free for Nuvio` : ""
      ]
        .filter(Boolean)
        .join(" · ")
    ),
    h("div.option-list", {}, options),
    h(
      "p.form-hint",
      {},
      isEpisode
        ? "The next episodes also get the smallest 1080p version that plays. Downloads run while Nuvio is open on screen, and carry on where they stopped if you leave."
        : "Downloads run while Nuvio is open on screen, and carry on where they stopped if you leave."
    )
  );
}

async function queueFollowing(context, first, count) {
  let meta = null;
  try {
    meta = await fetchMeta(context.type, context.metaId);
  } catch (_) {
    meta = null;
  }
  if (!meta) {
    toast("Couldn't load the episode list. Only this episode was added.");
    return;
  }
  const { seriesEpisodes, episodeContext, isReleased } = await import("./screens/detail.js");
  const next = followingEpisodes(seriesEpisodes(meta), context.videoId, count, isReleased);
  let order = first.order;
  for (const video of next) {
    if (anyFor(video.id)) continue;
    const entry = entryFrom(
      { ...episodeContext(meta, video), runtime: context.runtime },
      { addonName: first.addonName, bingeGroup: first.bingeGroup }
    );
    order += 1;
    entry.order = order;
    list.push(entry);
  }
  changed();
  pump();
}

// A small "Download" icon button for a stream card or the player.
export function downloadIconButton(onClick, size = 20) {
  return h(
    "button.stream-more",
    { type: "button", "aria-label": "Download", onclick: onClick },
    icon("download", size)
  );
}

// --- Start-up ---------------------------------------------------------------------
function resumeAfterLaunch() {
  let touched = false;
  for (const entry of list) {
    if (entry.status === "downloading") {
      entry.status = "queued";
      touched = true;
    }
  }
  if (touched) save();
}
resumeAfterLaunch();
if (supported()) {
  setTimeout(pump, 2500);
  setTimeout(checkSavedFormats, 3000);
  setTimeout(catchUpSubtitles, 6000);
  setTimeout(catchUpSkipTimes, 8000);
  window.addEventListener("online", () => {
    for (const e of list) if (e.status === "queued") e.retryAt = 0;
    pump();
    setTimeout(catchUpSkipTimes, 3000);
  });
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") {
      hiddenAt = Date.now();
      return;
    }
    if (active) holdScreen(true);
    for (const e of list) if (e.status === "queued") e.retryAt = 0;
    pump();
    // Back from another app: if the running download doesn't pick up again
    // within a few seconds, restart it from where it got to.
    if (hiddenAt && Date.now() - hiddenAt > 3000) setTimeout(() => restartIfStuck(8000), 8000);
  });
  setInterval(() => restartIfStuck(45000), 15000);
  window.addEventListener("pagehide", () => {
    if (Date.now() - lastSaved > 1000) save();
  });
}

// A line for the Downloads page and the Library: "3 downloading" etc.
export function downloadsSummary() {
  const running = list.filter((e) => e.status === "downloading" || e.status === "queued").length;
  const done = list.filter((e) => e.status === "done").length;
  return { running, done };
}

export function statusText(entry) {
  const total = entry.total || entry.expected || 0;
  const got = entry.received || 0;
  switch (entry.status) {
    case "done":
      return entry.unplayable
        ? `Won't play on this ${deviceWord()} (${codecName(entry.unplayable)} video) · ${formatBytes(entry.total || got)}`
        : `Ready to watch · ${formatBytes(entry.total || got)}`;
    case "downloading":
      return total
        ? `${formatBytes(got)} of ${formatBytes(total)} · ${Math.floor((got / total) * 100)}%`
        : `${formatBytes(got)} so far`;
    case "queued":
      return entry.error || (got ? `Waiting · ${formatBytes(got)} saved` : "Waiting");
    case "paused":
      return total ? `Paused · ${Math.floor((got / total) * 100)}%` : "Paused";
    case "failed":
      return entry.error || "Stopped";
    default:
      return "";
  }
}

export function progressRatio(entry) {
  if (entry.status === "done") return 1;
  const total = entry.total || entry.expected || 0;
  return total ? Math.min(1, (entry.received || 0) / total) : 0;
}

export { formatBytes };

// A small "Downloading 42%" chip on every page (but the player and the
// Downloads tab itself), so a download can be left to run while you browse.
// Tapping it opens Downloads.
export function mountDownloadChip({ hiddenOn = () => false, open = () => {} } = {}) {
  if (!supported()) return;
  const text = h("span.download-chip-text");
  const ring = h("span.download-chip-ring");
  const chip = h(
    "button.download-chip",
    { type: "button", "aria-label": "Downloads", onclick: () => open() },
    ring,
    text
  );
  chip.hidden = true;
  document.body.append(chip);
  let queuedRender = false;
  const render = () => {
    queuedRender = false;
    const running = list.filter((e) => e.status === "downloading" || e.status === "queued");
    if (!running.length || hiddenOn()) {
      chip.hidden = true;
      return;
    }
    const current = list.find((e) => e.status === "downloading") || running[0];
    const ratio = progressRatio(current);
    const more = running.length > 1 ? ` · ${running.length - 1} more` : "";
    text.textContent =
      current.status === "downloading"
        ? `Downloading ${Math.floor(ratio * 100)}%${more}`
        : `${current.error || "Waiting"}${more}`;
    ring.style.setProperty("--progress", `${Math.round(ratio * 360)}deg`);
    chip.hidden = false;
  };
  const later = () => {
    if (queuedRender) return;
    queuedRender = true;
    requestAnimationFrame(render);
  };
  window.addEventListener("nuvio:downloads", later);
  window.addEventListener("hashchange", later);
  render();
}
