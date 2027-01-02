// Companion sync: shares what the Nuvio account doesn't keep between the
// devices signed in to it (iPad, phone):
// - watch time for the Stats page and the AI picks,
// - Continue Watching cards removed by hand,
// - shows taken out of the Library by hand (auto-add leaves them out),
// - shows whose new episodes were already seen (the "New" badges),
// - the Live tab's playlists,
// - the settings (prefs.js says which: each device keeps a few of its own,
//   and the TV keeps its own look). They go with the account's first
//   profile, since settings belong to the device rather than a profile.
//
// It talks to the "nuvio-sync" worker (relay/sync-worker.js), which checks
// the Nuvio sign-in and keeps one copy per account and profile. Only Nuvio
// account profiles ("nuvio-N") take part, and only while uploads to the
// account are on (Settings > Nuvio account).
//
// Pulls happen with the account's own sync (at launch and when coming back
// to the app). Changes go up a couple of minutes after they happen, at most
// every ten minutes, and right away when the app is closed or hidden.
import { store } from "../store.js";
import { pref, syncedPrefs, applySyncedPrefs, isSyncedPref } from "../prefs.js";
import { account, accessToken, renewAccessToken, clientId } from "./nuvioAccount.js";
import { laterTimes, joinLists, otherLogs, newerLists } from "../companionCore.js";
import { statsEnabled } from "../smart.js";
import { profileIndex, SYNC_BASE } from "../castCore.js";
import { isTvMode } from "../tvCore.js";

const SYNC_URL = `${SYNC_BASE}/sync`;
const PUSH_DELAY_MS = 2 * 60 * 1000;
const MIN_GAP_MS = 10 * 60 * 1000;
// A changed setting or playlist goes up sooner, so the other devices have
// it the next time they're opened.
const SOON_MS = 8 * 1000;
export const LIVE_KEY = "nuvioTouch.livePlaylists";
export const LIVE_AT_KEY = "livePlaylistsAt";

export const companionStatus = { lastSync: 0, lastError: "", lastSettings: 0 };

const enabled = () => !!account() && !!pref("nuvio.upload", true) && navigator.onLine !== false;

function cloudProfiles() {
  return store
    .profiles()
    .map((p) => p.id)
    .filter((id) => profileIndex(id) > 0);
}

// Settings travel with the lowest-numbered account profile: every device
// signed in to the account has the same profiles, so they all pick the same.
function settingsProfile() {
  const ids = cloudProfiles().sort((a, b) => profileIndex(a) - profileIndex(b));
  return ids[0] || null;
}

function payload(profileId) {
  const body = {
    profile: profileIndex(profileId),
    device: clientId(),
    log: statsEnabled() ? store.readForProfile(profileId, "watchLog", null) : null,
    cwHidden: store.readForProfile(profileId, "cwHidden", {}) || {},
    skip: store.readForProfile(profileId, "autoLibrarySkip", []) || [],
    seen: store.readForProfile(profileId, "episodeSeen", {}) || {}
  };
  const liveAt = Number(store.readForProfile(profileId, LIVE_AT_KEY, 0)) || 0;
  if (liveAt) body.live = { lists: store.readForProfile(profileId, LIVE_KEY, []), at: liveAt };
  if (profileId === settingsProfile()) body.prefs = syncedPrefs({ tv: isTvMode() });
  return body;
}

async function post(body, { keepalive = false } = {}) {
  const send = (token) =>
    fetch(SYNC_URL, {
      method: "POST",
      keepalive: keepalive && body.length < 60000,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body
    });
  let res = await send(accessToken());
  if (res.status === 401) res = await send(await renewAccessToken());
  if (!res.ok) throw new Error(`sync ${res.status}`);
  return res.json();
}

// Takes the server's merged copy into this device's storage.
function apply(profileId, remote) {
  if (!remote || typeof remote !== "object") return;
  store.saveForProfile(profileId, "watchLogOthers", otherLogs(remote.devices, clientId()));

  const hidden = laterTimes(store.readForProfile(profileId, "cwHidden", {}), remote.cwHidden);
  if (hidden.changed) store.saveForProfile(profileId, "cwHidden", hidden.value);

  const skip = joinLists(store.readForProfile(profileId, "autoLibrarySkip", []), remote.skip);
  if (skip.changed) store.saveForProfile(profileId, "autoLibrarySkip", skip.value);

  const seen = laterTimes(store.readForProfile(profileId, "episodeSeen", {}), remote.seen);
  if (seen.changed) {
    store.saveForProfile(profileId, "episodeSeen", seen.value);
    window.dispatchEvent(new CustomEvent("nuvio:news"));
  }

  const live = newerLists(
    Number(store.readForProfile(profileId, LIVE_AT_KEY, 0)) || 0,
    remote.live
  );
  if (live) {
    store.saveForProfile(profileId, LIVE_KEY, live.lists);
    store.saveForProfile(profileId, LIVE_AT_KEY, live.at);
    window.dispatchEvent(new CustomEvent("nuvio:live-changed", { detail: { profileId } }));
  }

  if (profileId === settingsProfile() && remote.prefs) {
    const changed = applySyncedPrefs(remote.prefs, { tv: isTvMode() });
    if (changed.length) companionStatus.lastSettings = Date.now();
  }
}

async function syncProfile(profileId, options) {
  const remote = await post(JSON.stringify(payload(profileId)), options);
  apply(profileId, remote);
  dirty.delete(profileId);
  companionStatus.lastSync = Date.now();
  companionStatus.lastError = "";
}

// Sends this device's copy and takes in the other devices' (all Nuvio
// account profiles on this device).
let running = null;
export function pullCompanion() {
  if (!enabled()) return Promise.resolve();
  if (running) return running;
  running = (async () => {
    for (const profileId of cloudProfiles()) {
      try {
        await syncProfile(profileId);
      } catch (error) {
        companionStatus.lastError = error.message;
      }
    }
    lastPush = Date.now();
  })().finally(() => {
    running = null;
  });
  return running;
}

// --- Uploading changes ------------------------------------------------------------
const dirty = new Set();
let timer = null;
let lastPush = 0;

function pushDirty(options) {
  clearTimeout(timer);
  timer = null;
  if (!enabled() || !dirty.size) return Promise.resolve();
  lastPush = Date.now();
  return Promise.all(
    [...dirty].map((profileId) =>
      syncProfile(profileId, options).catch((error) => {
        companionStatus.lastError = error.message;
      })
    )
  );
}

let soonTimer = null;
function markDirty(profileId, { soon = false } = {}) {
  if (!profileIndex(profileId) || !enabled()) return;
  dirty.add(profileId);
  if (soon) {
    clearTimeout(soonTimer);
    soonTimer = setTimeout(() => {
      soonTimer = null;
      pushDirty();
    }, SOON_MS);
    return;
  }
  if (timer) return;
  const wait = Math.max(PUSH_DELAY_MS, lastPush + MIN_GAP_MS - Date.now());
  timer = setTimeout(() => pushDirty(), wait);
}

window.addEventListener("nuvio:local", (event) => {
  const { profileId, kind } = event.detail || {};
  markDirty(profileId, { soon: kind === "live" });
});

// A setting changed here (not one that just came from another device).
window.addEventListener("nuvio:pref", (event) => {
  const { key, synced } = event.detail || {};
  if (synced || (key !== "*" && !isSyncedPref(key, { tv: isTvMode() }))) return;
  const profileId = settingsProfile();
  if (profileId) markDirty(profileId, { soon: true });
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") pushDirty({ keepalive: true });
});
window.addEventListener("pagehide", () => pushDirty({ keepalive: true }));
