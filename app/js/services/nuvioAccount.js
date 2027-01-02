// Nuvio account: code sign-in (like the TV apps), a download of your
// profiles, add-ons, Continue Watching, watched history and library, and
// two-way sync: changes made here on a Nuvio profile are uploaded to the
// account (unless "nuvio.upload" is turned off in Settings).
import { store, PROFILE_COLORS } from "../store.js";
import { fetchMeta } from "../addons.js";
import { pref } from "../prefs.js";

const BASE = "https://api.nuvio.tv";
const KEY = "sb_publishable_1Clq8rlTVACkdcZuqr6_AD__xUUC_EN"; // Nuvio's public client key
const LOGIN_PAGE = "https://nuvio.tv/tv-login";
const ACCOUNT_KEY = "nuvioTouch.account";
const EPISODE_PREFIX = "__nuvio_episode__:";
const MAX_SECONDS_VALUE = 8 * 60 * 60;

export const CLOUD_PREFIX = "nuvio-";

function readAccount() {
  try {
    return JSON.parse(localStorage.getItem(ACCOUNT_KEY) || "null");
  } catch (_) {
    return null;
  }
}

function writeAccount(value) {
  try {
    if (value) localStorage.setItem(ACCOUNT_KEY, JSON.stringify(value));
    else localStorage.removeItem(ACCOUNT_KEY);
  } catch (_) {
    /* storage blocked */
  }
}

export function account() {
  const a = readAccount();
  return a?.accessToken ? a : null;
}

function emailOf(token) {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "="))).email || "";
  } catch (_) {
    return "";
  }
}

async function call(path, { method = "POST", body, token = KEY } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  const payload = body === undefined ? undefined : JSON.stringify(body);
  try {
    const response = await fetch(BASE + path, {
      method,
      signal: controller.signal,
      // While the app is being closed, let a small upload finish anyway.
      // (Browsers cap keepalive bodies at 64 KB in total, so stay well under.)
      keepalive: document.visibilityState === "hidden" && !!payload && payload.length < 16000,
      headers: {
        "Content-Type": "application/json",
        apikey: KEY,
        Authorization: `Bearer ${token}`
      },
      body: payload
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (_) {
      data = text;
    }
    if (!response.ok) {
      const error = new Error(
        data?.message || data?.msg || `Nuvio server error ${response.status}`
      );
      error.status = response.status;
      throw error;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// One refresh at a time. A sync sends several requests at once, and after an
// hour away they all find the sign-in expired together: each refresh token
// works once, so parallel refreshes could end the session on the server and
// quietly stop this device from syncing.
let refreshing = null;
function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const a = readAccount();
    if (!a?.refreshToken) throw new Error("Signed out");
    let data;
    try {
      data = await call("/auth/v1/token?grant_type=refresh_token", {
        body: { refresh_token: a.refreshToken }
      });
    } catch (error) {
      // The server no longer accepts this sign-in: say so, instead of
      // failing quietly on every sync from now on.
      if (error.status === 400 || error.status === 401 || error.status === 403)
        writeAccount({ ...a, needsSignIn: true });
      throw error;
    }
    const next = {
      ...readAccount(),
      accessToken: data.access_token,
      refreshToken: data.refresh_token || a.refreshToken,
      needsSignIn: false
    };
    writeAccount(next);
    return next;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

// Why this device isn't syncing with the Nuvio account, or "" when it is:
// "signed-out" (no sign-in), "sign-in" (the account needs signing in again),
// "failing" (the last few syncs failed for another reason).
export function syncProblem() {
  const a = readAccount();
  if (!a?.accessToken) return "signed-out";
  if (a.needsSignIn) return "sign-in";
  if ((a.failedSyncs || 0) >= 3) return "failing";
  return "";
}

// For the companion sync (companionSync.js): the current access token, and
// a fresh one after the sync server said it had expired.
export function accessToken() {
  return account()?.accessToken || "";
}
export async function renewAccessToken() {
  return (await refresh()).accessToken;
}

// Authenticated call with one token refresh on 401.
async function authed(path, options = {}) {
  let a = account();
  if (!a) throw new Error("Signed out");
  try {
    return await call(path, { ...options, token: a.accessToken });
  } catch (error) {
    if (error.status !== 401) throw error;
    a = await refresh();
    return call(path, { ...options, token: a.accessToken });
  }
}

// --- Sign-in ------------------------------------------------------------------
// Returns { code, url, expiresAt, finish(): Promise<boolean>, cancel() }.
export async function startSignIn() {
  let anon;
  try {
    anon = await call("/auth/v1/signup", { body: { data: { tv_client: "web" } } });
  } catch (_) {
    anon = await call("/auth/v1/token?grant_type=anonymous", { body: {} });
  }
  const anonToken = anon?.access_token;
  if (!anonToken) throw new Error("The Nuvio server didn't start a sign-in");
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const nonce = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  const res = await call("/rest/v1/rpc/start_tv_login_session", {
    token: anonToken,
    body: {
      p_device_nonce: nonce,
      p_redirect_base_url: LOGIN_PAGE,
      p_device_name: "Nuvio Touch (iPad web)"
    }
  });
  const row = Array.isArray(res) ? res[0] : res;
  const code = String(row?.code || row?.user_code || "");
  if (!code) throw new Error("The Nuvio server didn't return a code");
  const url = row.qr_content || row.web_url || `${LOGIN_PAGE}?code=${encodeURIComponent(code)}`;
  let cancelled = false;
  async function finish() {
    const until = new Date(row.expires_at || Date.now() + 10 * 60000).getTime();
    while (!cancelled && Date.now() < until) {
      const poll = await call("/rest/v1/rpc/poll_tv_login_session", {
        token: anonToken,
        body: { p_code: code, p_device_nonce: nonce }
      }).catch(() => null);
      const status = (Array.isArray(poll) ? poll[0] : poll)?.status;
      if (status === "approved") {
        const tokens = await call("/functions/v1/tv-logins-exchange", {
          token: anonToken,
          body: { code, device_nonce: nonce }
        });
        if (!tokens?.access_token) throw new Error("Sign-in was approved but no session came back");
        writeAccount({
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token,
          email: emailOf(tokens.access_token),
          signedInAt: Date.now()
        });
        return true;
      }
      if (status && status !== "pending") throw new Error(`Sign-in ${status}`);
      await new Promise((r) => setTimeout(r, 3000));
    }
    return false;
  }
  return { code, url, expiresAt: row.expires_at, finish, cancel: () => (cancelled = true) };
}

export async function signOut() {
  const a = account();
  if (a)
    await call("/auth/v1/logout?scope=local", { token: a.accessToken, body: {} }).catch(() => {});
  writeAccount(null);
}

// --- Download -----------------------------------------------------------------
function toMs(row, field) {
  const ms = row[`${field}_ms`];
  if (ms != null) return Number(ms) || 0;
  const raw = Number(row[field] || 0);
  const pairIsMs = Number(row.duration || 0) > MAX_SECONDS_VALUE;
  return pairIsMs || raw > MAX_SECONDS_VALUE ? raw : raw * 1000;
}

function timeOf(value) {
  if (value == null) return Date.now();
  const n = Number(value);
  if (Number.isFinite(n)) return n > 1e12 ? n : n * 1000;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : Date.now();
}

function videoIdOf(row) {
  const contentId = String(row.content_id || "");
  const raw = String(row.video_id || "");
  const season = row.season ?? row.season_number;
  const episode = row.episode ?? row.episode_number;
  if (raw && raw !== contentId && raw !== "main" && !raw.startsWith(EPISODE_PREFIX)) return raw;
  if (season != null && episode != null && Number(episode) > 0)
    return `${contentId}:${Number(season)}:${Number(episode)}`;
  return contentId;
}

async function withLimit(items, limit, task) {
  const out = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const index = i++;
        out[index] = await task(items[index]).catch(() => null);
      }
    })
  );
  return out;
}

// What downloaded completely this session, per profile. Uploads that send a
// full list (watched, library, add-ons, collections) only run for parts that
// came down whole, so an upload can never drop things the app didn't see.
const complete = new Map(); // profileId -> Set of kinds
export function downloadedKinds(profileId) {
  return complete.get(profileId) || new Set();
}
let downloading = false;
export function isDownloading() {
  return downloading;
}

async function pullPaged(fn, profileIndex, pageParams) {
  const all = [];
  for (let page = 0; page < 50; page += 1) {
    const { size, ...params } = pageParams(page); // size is ours, not sent
    const rows = await authed(`/rest/v1/rpc/${fn}`, {
      body: { p_profile_id: profileIndex, ...params }
    });
    if (!Array.isArray(rows)) throw new Error(`${fn} returned an invalid page`);
    all.push(...rows);
    if (rows.length < size) return all;
  }
  return all;
}

// Next Up from watch history: for each recently watched series, the episode
// after the furthest one watched (like the native app's Continue Watching).
const NEXT_UP_SHOWS = 15;
async function deriveNextUp(profileId) {
  const info = store.watchedInfo(profileId);
  const watched = new Set(store.readForProfile(profileId, "watched", []));
  const shows = new Map(); // contentId -> { season, episode, at }
  for (const [id, i] of Object.entries(info)) {
    if (!watched.has(id) || i.type !== "series" || !(Number(i.episode) > 0) || !i.contentId)
      continue;
    const cur = shows.get(i.contentId);
    const further =
      !cur || i.season > cur.season || (i.season === cur.season && i.episode > cur.episode);
    shows.set(i.contentId, {
      season: further ? Number(i.season) : cur.season,
      episode: further ? Number(i.episode) : cur.episode,
      at: Math.max(cur?.at || 0, Number(i.at) || 0)
    });
  }
  const recent = [...shows.entries()].sort((a, b) => b[1].at - a[1].at).slice(0, NEXT_UP_SHOWS);
  const map = store.readForProfile(profileId, "nextUp", {});
  await withLimit(recent, 4, async ([contentId, last]) => {
    const meta = await fetchMeta("series", contentId);
    if (!meta) return;
    const episodes = (meta.videos || [])
      .filter((v) => v && v.id && Number(v.season) > 0)
      .map((v) => ({ ...v, season: Number(v.season), episode: Number(v.episode ?? v.number) }))
      .sort((a, b) => a.season - b.season || a.episode - b.episode);
    const next = episodes.find(
      (v) => v.season > last.season || (v.season === last.season && v.episode > last.episode)
    );
    if (!next || watched.has(next.id)) {
      delete map[contentId];
      return;
    }
    map[contentId] = {
      type: "series",
      metaId: contentId,
      videoId: next.id,
      name: meta.name || "",
      poster: meta.poster || "",
      background: meta.background || "",
      logo: meta.logo || "",
      year: meta.year || "",
      season: next.season,
      episode: next.episode,
      episodeTitle: next.title || next.name || "",
      thumbnail: next.thumbnail || "",
      released: next.released || next.firstAired || "",
      updatedAt: last.at || Date.now()
    };
  });
  store.saveForProfile(profileId, "nextUp", map);
}

// Downloads everything and writes it into this app's local store.
// Returns a summary { profiles, addons, progress, watched, library, collections }.
let running = null;
export function downloadAccount() {
  // One download at a time: a second request joins the one in progress.
  if (running) return running;
  downloading = true;
  running = (async () => {
    try {
      // Waiting uploads are not sent first on purpose: the download decides
      // what was finished or removed elsewhere, and they go up after it.
      return await downloadAll();
    } catch (error) {
      const a = readAccount();
      if (a && navigator.onLine !== false)
        writeAccount({
          ...a,
          failedSyncs: (a.failedSyncs || 0) + 1,
          lastSyncError: error.message
        });
      throw error;
    } finally {
      downloading = false;
      running = null;
    }
  })();
  return running;
}

async function downloadAll() {
  const owner = await authed("/rest/v1/rpc/get_sync_owner", { body: {} });
  const remoteProfiles = (await authed("/rest/v1/rpc/sync_pull_profiles", { body: {} })) || [];
  const profiles = remoteProfiles
    .map((p) => ({
      index: Number(p.profile_index || p.id || 1),
      name: p.name || `Profile ${p.profile_index || 1}`,
      color: /^#[0-9a-f]{6}$/i.test(p.avatar_color_hex || "") ? p.avatar_color_hex : null
    }))
    .sort((a, b) => a.index - b.index);
  if (!profiles.length) profiles.push({ index: 1, name: "Profile 1", color: null });

  const summary = {
    profiles: profiles.length,
    addons: 0,
    progress: 0,
    watched: 0,
    library: 0,
    collections: 0
  };
  const local = store.profiles().filter((p) => !String(p.id).startsWith(CLOUD_PREFIX));
  const cloud = profiles.map((p, i) => ({
    id: `${CLOUD_PREFIX}${p.index}`,
    name: p.name,
    color: p.color || PROFILE_COLORS[i % PROFILE_COLORS.length],
    cloud: true
  }));
  store.saveProfiles([...cloud, ...local]);

  const ownerFilter = owner ? `user_id=eq.${encodeURIComponent(owner)}&` : "";
  for (const p of profiles) {
    const profileId = `${CLOUD_PREFIX}${p.index}`;
    const done = new Set();
    const attempt = (kind, promise) =>
      promise.then(
        (value) => {
          done.add(kind);
          return value;
        },
        () => null
      );
    const [addonRows, progressRows, watchedRows, libraryRows, collectionRows] = await Promise.all([
      attempt(
        "addons",
        authed(
          `/rest/v1/addons?${ownerFilter}profile_id=eq.${p.index}&select=url,sort_order,enabled,name&order=sort_order.asc`,
          {
            method: "GET"
          }
        )
      ),
      attempt(
        "progress",
        authed("/rest/v1/rpc/sync_pull_watch_progress", { body: { p_profile_id: p.index } })
      ),
      attempt(
        "watched",
        pullPaged("sync_pull_watched_items", p.index, (page) => ({
          p_page: page + 1,
          p_page_size: 900,
          size: 900
        }))
      ),
      attempt(
        "library",
        pullPaged("sync_pull_library", p.index, (page) => ({
          p_limit: 500,
          p_offset: page * 500,
          size: 500
        }))
      ),
      attempt(
        "collections",
        authed("/rest/v1/rpc/sync_pull_collections", { body: { p_profile_id: p.index } })
      )
    ]);
    complete.set(profileId, done);

    // Add-ons (per profile, in the account's order)
    if (addonRows) {
      const urls = addonRows
        .map((r) => String(r.url || "").trim())
        .filter((u) => /^https?:\/\//i.test(u));
      const disabled = addonRows
        .filter((r) => r.enabled === false)
        .map((r) => String(r.url).trim());
      if (urls.length) store.saveProfileAddons(profileId, urls, disabled);
      summary.addons += urls.length;
    }

    // Watched (with the details needed to upload it again)
    if (watchedRows) {
      const info = {};
      for (const r of watchedRows) {
        if (!r.content_id) continue;
        const id = videoIdOf(r);
        info[id] = {
          contentId: r.content_id,
          type: r.content_type || "movie",
          season: r.season == null ? null : Number(r.season),
          episode: r.episode == null ? null : Number(r.episode),
          title: r.title || "",
          at: timeOf(r.watched_at)
        };
      }
      // Un-marked on another device since the last sync: drop it here too.
      const gone = [...watchedBaseline(profileId)].filter((id) => !info[id]);
      if (gone.length) {
        const drop = new Set(gone);
        store.saveForProfile(
          profileId,
          "watched",
          store.readForProfile(profileId, "watched", []).filter((id) => !drop.has(id))
        );
      }
      store.mergeForProfile(profileId, "watched", Object.keys(info));
      store.mergeWatchedInfo(profileId, info);
      rememberWatched(profileId, Object.keys(info));
      summary.watched += Object.keys(info).length;
    }

    // Library
    if (libraryRows) {
      const library = libraryRows
        .filter((r) => r.content_id)
        .map((r) => ({
          id: r.content_id,
          type: r.content_type || "movie",
          name: r.name || r.title || "",
          poster: r.poster || "",
          background: r.background || "",
          description: r.description || "",
          year: String(r.release_info || "").match(/\d{4}/)?.[0] || "",
          releaseInfo: r.release_info || "",
          posterShape: r.poster_shape || "",
          addonBaseUrl: r.addon_base_url || "",
          addedAt: timeOf(r.added_at || r.updated_at || r.created_at)
        }))
        .sort((a, b) => b.addedAt - a.addedAt);
      // Removed on another device since the last sync: drop it here too.
      const incomingIds = new Set(library.map((x) => x.id));
      const wasSynced = idBaseline("library", profileId);
      store.saveForProfile(
        profileId,
        "library",
        store
          .readForProfile(profileId, "library", [])
          .filter((x) => !wasSynced.has(x.id) || incomingIds.has(x.id))
      );
      store.mergeForProfile(profileId, "library", library);
      rememberIds("library", profileId, [...incomingIds]);
      summary.library += library.length;
    }

    // Collections
    if (collectionRows) {
      const blob = Array.isArray(collectionRows) ? collectionRows[0] : collectionRows;
      let list = blob?.collections_json ?? blob?.collectionsJson ?? [];
      if (typeof list === "string") {
        try {
          list = JSON.parse(list);
        } catch (_) {
          list = [];
        }
      }
      if (Array.isArray(list) && list.length) {
        store.saveForProfile(profileId, "collections", list);
        summary.collections += list.length;
      }
    }

    // Continue Watching: add titles and artwork from the add-ons.
    if (progressRows) {
      const rows = progressRows.filter((r) => r.content_id);
      const metas = new Map();
      const ids = [...new Set(rows.map((r) => `${r.content_type || "movie"}|${r.content_id}`))];
      await withLimit(ids, 4, async (key) => {
        const [type, id] = key.split("|");
        metas.set(key, await fetchMeta(type, id));
      });
      const progress = {};
      for (const r of rows) {
        const type = r.content_type || "movie";
        const meta = metas.get(`${type}|${r.content_id}`) || {};
        const videoId = videoIdOf(r);
        const season = r.season ?? r.season_number;
        const episode = r.episode ?? r.episode_number;
        const video = (meta.videos || []).find((v) => v.id === videoId);
        const durationMs = toMs(r, "duration");
        const positionMs = toMs(r, "position");
        if (!(durationMs > 0) || positionMs <= 0) continue;
        progress[videoId] = {
          type,
          metaId: r.content_id,
          videoId,
          name: meta.name || r.name || r.content_id,
          poster: meta.poster || "",
          background: meta.background || "",
          logo: meta.logo || "",
          year: meta.year || "",
          description: meta.description || "",
          season: season != null && Number(episode) > 0 ? Number(season) : undefined,
          episode: season != null && Number(episode) > 0 ? Number(episode) : undefined,
          episodeTitle: video?.title || video?.name || "",
          thumbnail: video?.thumbnail || "",
          remoteVideoId: r.video_id || "",
          time: positionMs / 1000,
          duration: durationMs / 1000,
          updatedAt: timeOf(r.updated_at ?? r.last_watched)
        };
      }
      // Finished or removed on another device since the last sync: drop the
      // copy here, so it isn't uploaded again.
      const incomingKeys = new Set(
        rows.map((r) =>
          progressKey({
            metaId: r.content_id,
            season: r.season ?? r.season_number,
            episode: r.episode ?? r.episode_number
          })
        )
      );
      const wasSynced = baselineKeys(profileId);
      const localProgress = store.readForProfile(profileId, "progress", {});
      for (const [id, e] of Object.entries(localProgress)) {
        const key = progressKey(e);
        if (wasSynced.has(key) && !incomingKeys.has(key)) delete localProgress[id];
      }
      store.saveForProfile(profileId, "progress", localProgress);
      store.mergeForProfile(profileId, "progress", progress);
      try {
        localStorage.setItem(baselineKey(profileId), JSON.stringify([...incomingKeys]));
      } catch (_) {
        /* ignore */
      }
      summary.progress += Object.keys(progress).length;
    }
  }

  for (const p of profiles) await deriveNextUp(`${CLOUD_PREFIX}${p.index}`).catch(() => {});

  const a = readAccount();
  if (a)
    writeAccount({
      ...a,
      lastSync: Date.now(),
      lastSummary: summary,
      failedSyncs: 0,
      lastSyncError: "",
      needsSignIn: false
    });
  window.dispatchEvent(new Event("nuvio:addons-changed"));
  window.dispatchEvent(new Event("nuvio:collections-changed"));
  return summary;
}

// --- Upload (two-way sync) ------------------------------------------------------
// Mirrors what Nuvio's own apps send. Rules:
// - never send an empty list (an empty list must never mean "delete all");
// - progress deletions go through Nuvio's delete function, per item;
// - full-list uploads (watched, library, add-ons) only after that list was
//   downloaded completely this session.
const MIN_PROGRESS_SYNC_MS = 60000;

export function clientId() {
  try {
    let id = localStorage.getItem("nuvioTouch.clientId");
    if (!/^[A-Za-z0-9_-]{16,96}$/.test(id || "")) {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      id = `nuvio-touch-${[...bytes].map((b) => (b % 36).toString(36)).join("")}`;
      localStorage.setItem("nuvioTouch.clientId", id);
    }
    return id;
  } catch (_) {
    return "nuvio-touch-volatile-client";
  }
}

const profileIndex = (profileId) => Number(String(profileId).slice(CLOUD_PREFIX.length)) || 1;

function progressKey(entry) {
  const season = Number(entry.season);
  const episode = Number(entry.episode);
  if (entry.metaId && Number.isInteger(season) && season >= 0 && episode > 0)
    return `${entry.metaId}_s${season}e${episode}`;
  return String(entry.metaId || "");
}

function baselineKey(profileId) {
  return `nuvioTouch.syncBaseline.${profileId}`;
}
function rememberProgressKeys(profileId, entries) {
  try {
    const keys = [...new Set(entries.map(progressKey).filter(Boolean))];
    localStorage.setItem(baselineKey(profileId), JSON.stringify(keys));
  } catch (_) {
    /* ignore */
  }
}
function baselineKeys(profileId) {
  try {
    return new Set(JSON.parse(localStorage.getItem(baselineKey(profileId)) || "[]"));
  } catch (_) {
    return new Set();
  }
}

// What each Continue Watching entry looked like when it was last uploaded
// (this app session only), so an upload sends just the entries that changed.
const sentProgress = new Map(); // `${profileId}|${progress_key}` -> "position|duration"

async function pushProgress(profileId) {
  const p = profileIndex(profileId);
  const entries = Object.values(store.readForProfile(profileId, "progress", {})).filter(
    (e) => e?.metaId
  );
  const currentKeys = new Set(entries.map(progressKey));
  const removed = [...baselineKeys(profileId)].filter((k) => k && !currentKeys.has(k));
  if (removed.length) {
    await authed("/rest/v1/rpc/sync_delete_watch_progress", {
      body: { p_profile_id: p, p_keys: removed, p_origin_client_id: clientId() }
    });
  }
  const rows = entries
    .filter((e) => !(e.duration > 0) || e.duration * 1000 >= MIN_PROGRESS_SYNC_MS)
    .map((e) => {
      const episodic = Number(e.episode) > 0 && e.season != null;
      return {
        content_id: e.metaId,
        content_type: e.type || "movie",
        video_id: e.remoteVideoId || (e.videoId && e.videoId !== e.metaId ? e.videoId : e.metaId),
        season: episodic ? Number(e.season) : null,
        episode: episodic ? Number(e.episode) : null,
        position: Math.max(0, Math.trunc((e.time || 0) * 1000)),
        duration: Math.max(0, Math.trunc((e.duration || 0) * 1000)),
        last_watched: Number(e.updatedAt || Date.now()),
        progress_key: progressKey(e)
      };
    });
  const signature = (r) => `${r.position}|${r.duration}`;
  const changed = rows.filter(
    (r) => sentProgress.get(`${profileId}|${r.progress_key}`) !== signature(r)
  );
  if (changed.length) {
    await authed("/rest/v1/rpc/sync_push_watch_progress", {
      body: { p_profile_id: p, p_entries: changed, p_origin_client_id: clientId() }
    });
    for (const r of changed) sentProgress.set(`${profileId}|${r.progress_key}`, signature(r));
  }
  rememberProgressKeys(
    profileId,
    rows.map((r) => ({ metaId: r.content_id, season: r.season, episode: r.episode }))
  );
}

function idBaseline(kind, profileId) {
  try {
    return new Set(
      JSON.parse(localStorage.getItem(`nuvioTouch.syncBase.${kind}.${profileId}`) || "[]")
    );
  } catch (_) {
    return new Set();
  }
}
function rememberIds(kind, profileId, ids) {
  try {
    localStorage.setItem(
      `nuvioTouch.syncBase.${kind}.${profileId}`,
      JSON.stringify([...new Set(ids)])
    );
  } catch (_) {
    /* ignore */
  }
}

function watchedBaseline(profileId) {
  try {
    return new Set(
      JSON.parse(localStorage.getItem(`nuvioTouch.watchedBaseline.${profileId}`) || "[]")
    );
  } catch (_) {
    return new Set();
  }
}
function rememberWatched(profileId, ids) {
  try {
    localStorage.setItem(
      `nuvioTouch.watchedBaseline.${profileId}`,
      JSON.stringify([...new Set(ids)])
    );
  } catch (_) {
    /* ignore */
  }
}

async function pushWatched(profileId) {
  if (!downloadedKinds(profileId).has("watched")) return;
  const info = store.watchedInfo(profileId);
  const ids = store.readForProfile(profileId, "watched", []);
  // Un-marked since the last sync: delete those on the account.
  const current = new Set(ids);
  const removed = [...watchedBaseline(profileId)]
    .filter((id) => !current.has(id) && info[id]?.contentId)
    .map((id) => {
      const key = { content_id: info[id].contentId };
      if (info[id].season != null) key.season = Number(info[id].season);
      if (info[id].episode != null) key.episode = Number(info[id].episode);
      return key;
    });
  if (removed.length) {
    await authed("/rest/v1/rpc/sync_delete_watched_items", {
      body: { p_profile_id: profileIndex(profileId), p_keys: removed }
    });
  }
  // The baseline lists what the account has: only ids that get uploaded.
  // It's recorded only once the upload succeeds: if it fails (offline), the
  // next download must not read these as "un-marked on another device".
  const baseline = ids.filter((id) =>
    info[id]?.contentId
      ? info[id].type !== "series" || info[id].episode != null
      : /^(tt\d+):(\d+):(\d+)$/.test(String(id))
  );
  const items = ids
    .map((id) => {
      const i = info[id];
      if (i?.contentId) return i;
      const m = String(id).match(/^(tt\d+):(\d+):(\d+)$/);
      if (m)
        return {
          contentId: m[1],
          type: "series",
          season: Number(m[2]),
          episode: Number(m[3]),
          title: "",
          at: Date.now()
        };
      return null;
    })
    .filter(Boolean)
    // A whole series marked watched has no single episode to send.
    .filter((i) => i.type !== "series" || i.episode != null);
  if (!items.length) {
    rememberWatched(profileId, baseline);
    return;
  }
  await authed("/rest/v1/rpc/sync_push_watched_items", {
    body: {
      p_profile_id: profileIndex(profileId),
      p_items: items.map((i) => ({
        content_id: i.contentId,
        content_type: i.type || "movie",
        title: i.title || "",
        season: i.season == null ? null : Number(i.season),
        episode: i.episode == null ? null : Number(i.episode),
        watched_at: Number(i.at || Date.now())
      }))
    }
  });
  rememberWatched(profileId, baseline);
}

async function pushLibrary(profileId) {
  if (!downloadedKinds(profileId).has("library")) return;
  const items = store.readForProfile(profileId, "library", []).filter((i) => i?.id);
  if (!items.length) return;
  await authed("/rest/v1/rpc/sync_push_library", {
    body: {
      p_profile_id: profileIndex(profileId),
      p_items: items.map((i) => ({
        content_id: i.id,
        content_type: i.type || "movie",
        name: i.name || "Untitled",
        poster: i.poster || null,
        poster_shape: i.posterShape || "POSTER",
        background: i.background || null,
        description: i.description || "",
        release_info: i.releaseInfo || i.year || "",
        imdb_rating: null,
        genres: [],
        addon_base_url: i.addonBaseUrl || null,
        added_at: Number(i.addedAt || Date.now())
      }))
    }
  });
  rememberIds(
    "library",
    profileId,
    items.map((i) => i.id)
  );
}

async function pushAddons(profileId) {
  if (!downloadedKinds(profileId).has("addons")) return;
  const urls = store.readForProfile(profileId, "addons", []);
  if (!urls.length) return;
  const disabled = new Set(store.readForProfile(profileId, "addonsDisabled", []));
  await authed("/rest/v1/rpc/sync_push_addons", {
    body: {
      p_profile_id: profileIndex(profileId),
      p_addons: urls.map((url, index) => ({ url, sort_order: index, enabled: !disabled.has(url) })),
      p_origin_client_id: clientId()
    }
  });
}

export async function pushCollections(profileId) {
  const list = store.readForProfile(profileId, "collections", []);
  if (!account() || !String(profileId).startsWith(CLOUD_PREFIX) || !list.length) return false;
  await authed("/rest/v1/rpc/sync_push_collections", {
    body: { p_profile_id: profileIndex(profileId), p_collections_json: list }
  });
  return true;
}

const PUSHERS = {
  progress: pushProgress,
  watched: pushWatched,
  library: pushLibrary,
  addons: pushAddons
};
const timers = new Map(); // key -> { timer, run }
export const syncStatus = { lastPush: 0, lastError: "" };

function runPush(kind, profileId) {
  return PUSHERS[kind](profileId)
    .then(() => {
      syncStatus.lastPush = Date.now();
      syncStatus.lastError = "";
    })
    .catch((error) => {
      syncStatus.lastError = `${kind}: ${error.message}`;
    });
}

// Sends any changes still waiting for their upload, right now.
export function flushUploads() {
  const runs = [...timers.values()].map(({ timer, run }) => {
    clearTimeout(timer);
    return run();
  });
  timers.clear();
  return Promise.all(runs);
}

// Closing or switching away from the app: upload straight away so the other
// devices see the change.
// (Not mid-download: those uploads must wait for the download to finish.)
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden" && !downloading) flushUploads();
});
window.addEventListener("pagehide", () => !downloading && flushUploads());

// Signing out: upload what's pending, end the session, and remove the
// account's profiles and their data from this device. Everything stays in
// the Nuvio account and comes back when signing in again.
export async function signOutEverywhere() {
  await Promise.race([flushUploads(), new Promise((r) => setTimeout(r, 5000))]);
  const cloudIds = store
    .profiles()
    .map((p) => String(p.id))
    .filter((id) => id.startsWith(CLOUD_PREFIX));
  await signOut();
  for (const id of cloudIds) store.removeProfile(id);
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("nuvioTouch.") && cloudIds.some((id) => key.endsWith(`.${id}`)))
        localStorage.removeItem(key);
    }
    const active = String(
      store.activeProfileId || sessionStorage.getItem("nuvioTouch.activeProfile") || ""
    );
    if (
      active.startsWith(CLOUD_PREFIX) ||
      String(store.lastProfileId() || "").startsWith(CLOUD_PREFIX)
    )
      store.forgetActiveProfile();
  } catch (_) {
    /* storage blocked */
  }
  return cloudIds.length;
}

// Changes on a Nuvio profile are uploaded a few seconds later. The player
// saves the playing position every few seconds, so Continue Watching goes up
// at most once a minute while playing, and straight away when playback is
// paused or closed ("nuvio:progress-settled") or the app is left.
const PROGRESS_UPLOAD_MS = 60000;
window.addEventListener("nuvio:data", (event) => {
  const { kind, profileId } = event.detail || {};
  const push = PUSHERS[kind];
  if (!push || downloading || !account() || !String(profileId || "").startsWith(CLOUD_PREFIX))
    return;
  if (!pref("nuvio.upload", true)) return;
  const key = `${profileId}|${kind}`;
  // An upload already waiting will send the latest data when it runs.
  if (kind === "progress" && timers.has(key)) return;
  clearTimeout(timers.get(key)?.timer);
  const run = () => runPush(kind, profileId);
  timers.set(key, {
    run,
    timer: setTimeout(
      () => {
        timers.delete(key);
        run();
      },
      kind === "progress" ? PROGRESS_UPLOAD_MS : 4000
    )
  });
});
window.addEventListener("nuvio:progress-settled", () => {
  if (downloading) return;
  for (const [key, { timer, run }] of timers) {
    if (!key.endsWith("|progress")) continue;
    clearTimeout(timer);
    timers.delete(key);
    run();
  }
});
