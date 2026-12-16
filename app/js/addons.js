// Stremio add-on protocol client: manifests, catalogs, metadata and streams.
import { store } from "./store.js";
import { pref } from "./prefs.js";

const responseCache = new Map();
const MAX_CACHED = 300; // oldest answers are dropped beyond this

async function getJSON(url, { timeout = 15000, cache = true } = {}) {
  if (cache && responseCache.has(url)) return responseCache.get(url);
  const request = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  })();
  if (cache) {
    responseCache.set(url, request);
    while (responseCache.size > MAX_CACHED) responseCache.delete(responseCache.keys().next().value);
    request.catch(() => responseCache.delete(url));
  }
  return request;
}

// Drops a cached response (used by an add-on's Refresh button).
export function forgetCached(url) {
  responseCache.delete(url);
}

export function normalizeManifestUrl(input) {
  let url = String(input || "").trim();
  if (!url) return "";
  if (url.startsWith("stremio://")) url = `https://${url.slice("stremio://".length)}`;
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
  } catch (_) {
    return "";
  }
  if (!/\/manifest\.json(\?.*)?$/i.test(url)) url = `${url.replace(/\/+$/, "")}/manifest.json`;
  return url;
}

function baseOf(manifestUrl) {
  return manifestUrl.replace(/\/manifest\.json(\?.*)?$/i, "");
}

export async function fetchManifest(manifestUrl) {
  const manifest = await getJSON(manifestUrl);
  if (!manifest || !manifest.id) throw new Error("Not an add-on manifest");
  return { url: manifestUrl, base: baseOf(manifestUrl), manifest };
}

let allAddonsPromise = null;
let allAddonsKey = "";
let allAddonsRetry = false; // the last load had add-ons whose manifest didn't load
let loadGeneration = 0;
let retrying = null; // a second try at the failed manifests, while it runs
let retryAfter = 0;
const RETRY_WAIT_MS = 3000; // how long a caller waits for that second try
const RETRY_BACKOFF_MS = 30000; // after a second try fails, the next one waits this long

function loadManifests(urls) {
  return Promise.all(
    urls.map((url) =>
      fetchManifest(url).catch((error) => ({ url, base: baseOf(url), manifest: null, error }))
    )
  );
}

// The list from `promise` if it comes within `ms`, else `fallback`.
function withinOr(promise, ms, fallback) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function retryFailedManifests() {
  const generation = loadGeneration;
  const before = allAddonsPromise;
  // An add-on that loaded before keeps its manifest even if this try fails.
  const attempt = Promise.all([before, loadManifests(store.addonUrls())]).then(([had, list]) =>
    list.map((addon) =>
      addon.manifest ? addon : had.find((h) => h.url === addon.url && h.manifest) || addon
    )
  );
  retrying = attempt;
  attempt.then((list) => {
    if (retrying === attempt) retrying = null;
    if (generation !== loadGeneration) return; // the list changed meanwhile
    allAddonsPromise = attempt;
    allAddonsRetry = list.some((addon) => !addon.manifest);
    retryAfter = Date.now() + RETRY_BACKOFF_MS;
  });
}

// All installed add-ons in the user's order, each with { enabled }.
// Reloaded when the list changes (e.g. switching to a profile with its own).
// While any add-on failed to load (offline at launch, or too slow), the
// failed ones are tried again: manifests that did load are still cached, so
// that costs little. Callers wait at most a few seconds for that try, then get
// the list they had, and after a failed try the next waits half a minute.
export function loadAllAddons({ refresh = false } = {}) {
  const key = store.addonUrls().join("\n");
  let ready;
  if (!allAddonsPromise || refresh || key !== allAddonsKey) {
    loadGeneration += 1;
    const generation = loadGeneration;
    allAddonsKey = key;
    allAddonsRetry = false;
    retrying = null;
    retryAfter = 0;
    const attempt = loadManifests(store.addonUrls());
    allAddonsPromise = attempt;
    attempt.then((list) => {
      if (generation === loadGeneration) allAddonsRetry = list.some((addon) => !addon.manifest);
    });
    ready = attempt;
  } else if (allAddonsRetry && (retrying || Date.now() >= retryAfter)) {
    if (!retrying) retryFailedManifests();
    ready = withinOr(retrying, RETRY_WAIT_MS, allAddonsPromise);
  } else {
    ready = allAddonsPromise;
  }
  const disabled = store.disabledAddons();
  return ready.then((list) =>
    list.map((addon) => ({ ...addon, enabled: !disabled.has(addon.url) }))
  );
}

// Enabled add-ons only: what catalogs, details, streams and subtitles use.
export async function loadAddons({ refresh = false } = {}) {
  return (await loadAllAddons({ refresh })).filter((addon) => addon.enabled);
}

function resourceEntry(manifest, name) {
  for (const resource of manifest?.resources || []) {
    if (resource === name) return { name, types: manifest.types, idPrefixes: manifest.idPrefixes };
    if (resource && resource.name === name) {
      return {
        name,
        types: resource.types || manifest.types,
        idPrefixes: resource.idPrefixes || manifest.idPrefixes
      };
    }
  }
  return null;
}

export function supports(addon, resourceName, type, id) {
  const entry = resourceEntry(addon.manifest, resourceName);
  if (!entry) return false;
  if (entry.types && type && !entry.types.includes(type)) return false;
  if (entry.idPrefixes && id && !entry.idPrefixes.some((prefix) => String(id).startsWith(prefix)))
    return false;
  return true;
}

function extraPath(extra = {}) {
  const parts = Object.entries(extra)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`);
  return parts.length ? `/${parts.join("&")}` : "";
}

export function catalogRequiresExtra(catalog) {
  if (Array.isArray(catalog.extraRequired) && catalog.extraRequired.length) return true;
  return (catalog.extra || []).some((extra) => extra.isRequired);
}

export function catalogSupportsExtra(catalog, name) {
  return (
    (catalog.extra || []).some((extra) => extra.name === name) ||
    (catalog.extraSupported || []).includes(name)
  );
}

export function typeLabel(type) {
  if (type === "movie") return "Movies";
  if (type === "series") return "Series";
  return type ? type.charAt(0).toUpperCase() + type.slice(1) : "";
}

// Home/Discover catalogs: everything that can be listed without input.
export async function listCatalogs() {
  const addons = await loadAddons();
  const out = [];
  for (const addon of addons) {
    if (!addon.manifest) continue;
    for (const catalog of addon.manifest.catalogs || []) {
      if (catalogRequiresExtra(catalog)) continue;
      out.push({ addon, catalog, key: `${addon.manifest.id}:${catalog.type}:${catalog.id}` });
    }
  }
  return out;
}

export async function fetchCatalog({ addon, catalog }, extra = {}) {
  const url = `${addon.base}/catalog/${catalog.type}/${encodeURIComponent(catalog.id)}${extraPath(extra)}.json`;
  const data = await getJSON(url);
  return (data?.metas || []).map(normalizeMeta);
}

export async function search(query) {
  const addons = await loadAddons();
  const jobs = [];
  for (const addon of addons) {
    if (!addon.manifest) continue;
    for (const catalog of addon.manifest.catalogs || []) {
      if (!catalogSupportsExtra(catalog, "search")) continue;
      jobs.push(
        fetchCatalog({ addon, catalog }, { search: query })
          .then((items) => ({ addon, catalog, items }))
          .catch(() => ({ addon, catalog, items: [] }))
      );
    }
  }
  return Promise.all(jobs);
}

// The first meta add-on is asked at once; each next one is asked
// META_STAGGER_MS later, or straight away once every add-on before it has
// answered with nothing, so a quick first add-on is usually the only one asked
// (the Detail screen and background refreshes both use this).
const META_STAGGER_MS = 1500;
// After this long, the first answer that came is used even if an add-on higher
// in the user's order is still being asked.
const META_GRACE_MS = 3000;

// The first add-on in the user's order with a meta for the title wins; a
// hanging one no longer costs 15 s.
export async function fetchMeta(type, id) {
  const addons = (await loadAddons()).filter(
    (addon) => addon.manifest && supports(addon, "meta", type, id)
  );
  // One per add-on: undefined while unasked or asked, then its meta or null.
  const metas = addons.map(() => undefined);
  const asked = addons.map(() => false);
  const timers = [];
  return new Promise((resolve) => {
    let finished = false;
    let graceOver = false;
    const finish = (meta) => {
      if (finished) return;
      finished = true;
      timers.forEach(clearTimeout);
      resolve(meta);
    };
    const check = () => {
      if (finished) return;
      const first = metas.findIndex((meta) => meta !== null);
      if (first < 0) return finish(null);
      if (metas[first]) return finish(metas[first]);
      if (graceOver && metas.some(Boolean)) return finish(metas.find(Boolean));
      // Everyone before the first open one said nothing: ask it now.
      if (!asked[first]) ask(first);
    };
    const ask = (i) => {
      if (finished || asked[i]) return;
      asked[i] = true;
      getJSON(`${addons[i].base}/meta/${type}/${encodeURIComponent(id)}.json`)
        .then((data) => (data?.meta ? normalizeMeta(data.meta) : null))
        .catch(() => null)
        .then((meta) => {
          metas[i] = meta;
          check();
        });
    };
    if (addons.length) {
      ask(0);
      for (let i = 1; i < addons.length; i++) {
        timers.push(setTimeout(() => ask(i), i * META_STAGGER_MS));
      }
      timers.push(
        setTimeout(() => {
          graceOver = true;
          check();
        }, META_GRACE_MS)
      );
    }
    check();
  });
}

// "Preload Next Episode Sources": results gathered early are replayed to the
// next fetchStreams call for the same video (for a few minutes).
const preloaded = new Map();
const PRELOAD_TTL_MS = 5 * 60 * 1000;

export function preloadStreams(type, videoId) {
  const key = `${type}/${videoId}`;
  if (preloaded.has(key)) return;
  const results = [];
  const done = fetchStreamsLive(type, videoId, (r) => results.push(r)).then((count) => ({
    results,
    count
  }));
  preloaded.set(key, { at: Date.now(), done });
}

// { refresh: true } (the Streams screen's Refresh button) asks every add-on
// again instead of reusing answers from the last few minutes.
export async function fetchStreams(type, videoId, onResult, { refresh = false } = {}) {
  const key = `${type}/${videoId}`;
  const hit = preloaded.get(key);
  preloaded.delete(key);
  if (hit && !refresh && Date.now() - hit.at < PRELOAD_TTL_MS) {
    const { results, count } = await hit.done;
    if (results.some((r) => r.streams.length)) {
      results.forEach(onResult);
      return count;
    }
  }
  return fetchStreamsLive(type, videoId, onResult, { refresh });
}

// Each add-on's answer for a video, kept for a few minutes, so opening the
// player from the Streams screen, or the player's fallback to another source,
// doesn't ask every add-on again and wait for the slowest one. Failed and
// empty answers aren't kept.
const streamAnswers = new Map();
const STREAM_ANSWER_TTL_MS = 3 * 60 * 1000;

function keepStreamAnswer(key, streams) {
  const now = Date.now();
  for (const [k, kept] of streamAnswers) {
    if (now - kept.at >= STREAM_ANSWER_TTL_MS) streamAnswers.delete(k);
  }
  streamAnswers.set(key, { at: now, streams });
  while (streamAnswers.size > MAX_CACHED) streamAnswers.delete(streamAnswers.keys().next().value);
}

// Calls onResult({ addon, streams, error }) as each add-on answers.
async function fetchStreamsLive(type, videoId, onResult, { refresh = false } = {}) {
  const addons = (await loadAddons()).filter(
    (addon) => addon.manifest && supports(addon, "stream", type, videoId)
  );
  await Promise.all(
    addons.map(async (addon) => {
      const url = `${addon.base}/stream/${type}/${encodeURIComponent(videoId)}.json`;
      const kept = streamAnswers.get(url);
      if (!refresh && kept && Date.now() - kept.at < STREAM_ANSWER_TTL_MS) {
        onResult({ addon, streams: [...kept.streams] });
        return;
      }
      try {
        const data = await getJSON(url, { timeout: 25000, cache: false });
        const streams = data?.streams || [];
        // An empty answer isn't kept: add-ons that scrape often find more a
        // moment later.
        if (streams.length) keepStreamAnswer(url, streams);
        else streamAnswers.delete(url);
        onResult({ addon, streams });
      } catch (error) {
        streamAnswers.delete(url);
        onResult({ addon, streams: [], error });
      }
    })
  );
  return addons.length;
}

// Used when none of the installed add-ons provide subtitles (can be turned
// off in Settings > Playback > Subtitles).
const BUILTIN_SUBTITLES = {
  url: "https://opensubtitles-v3.strem.io/manifest.json",
  base: "https://opensubtitles-v3.strem.io",
  manifest: {
    id: "org.stremio.opensubtitlesv3",
    name: "OpenSubtitles",
    resources: ["subtitles"],
    types: ["movie", "series"],
    idPrefixes: ["tt"]
  }
};

// Subtitles from every add-on with a "subtitles" resource.
export async function fetchSubtitles(type, videoId) {
  let addons = (await loadAddons()).filter(
    (addon) => addon.manifest && supports(addon, "subtitles", type, videoId)
  );
  if (
    !addons.length &&
    pref("subs.builtin", true) &&
    supports(BUILTIN_SUBTITLES, "subtitles", type, videoId)
  ) {
    addons = [BUILTIN_SUBTITLES];
  }
  const results = await Promise.all(
    addons.map(async (addon) => {
      try {
        const data = await getJSON(
          `${addon.base}/subtitles/${type}/${encodeURIComponent(videoId)}.json`,
          {
            timeout: 15000
          }
        );
        return (data?.subtitles || []).map((sub) => ({ ...sub, addonName: addon.manifest.name }));
      } catch (_) {
        return [];
      }
    })
  );
  return results.flat();
}

const METAHUB = "https://images.metahub.space";

export function normalizeMeta(meta = {}) {
  const imdb = /^tt\d+/.test(String(meta.id || "")) ? String(meta.id).match(/^tt\d+/)[0] : "";
  const year = String(meta.releaseInfo || meta.year || "").match(/\d{4}/)?.[0] || "";
  return {
    ...meta,
    year,
    poster: meta.poster || (imdb ? `${METAHUB}/poster/medium/${imdb}/img` : ""),
    background: meta.background || (imdb ? `${METAHUB}/background/medium/${imdb}/img` : ""),
    logo: meta.logo || (imdb ? `${METAHUB}/logo/medium/${imdb}/img` : "")
  };
}
