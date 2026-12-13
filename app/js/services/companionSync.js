// Companion sync: shares what the Nuvio account doesn't keep between the
// devices signed in to it (iPad, phone):
// - watch time for the Stats page and the AI picks,
// - Continue Watching cards removed by hand,
// - shows taken out of the Library by hand (auto-add leaves them out),
// - shows whose new episodes were already seen (the "New" badges).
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
import { pref } from "../prefs.js";
import { account, accessToken, renewAccessToken, clientId, CLOUD_PREFIX } from "./nuvioAccount.js";
import { laterTimes, joinLists, otherLogs } from "../companionCore.js";
import { statsEnabled } from "../smart.js";

const SYNC_URL = "https://nuvio-sync.nuvio-ff2c9472.workers.dev/sync";
const PUSH_DELAY_MS = 2 * 60 * 1000;
const MIN_GAP_MS = 10 * 60 * 1000;

export const companionStatus = { lastSync: 0, lastError: "" };

const indexOf = (profileId) => {
  const m = /^nuvio-(\d+)$/.exec(String(profileId || ""));
  return m && String(profileId).startsWith(CLOUD_PREFIX) ? Number(m[1]) : 0;
};

const enabled = () => !!account() && !!pref("nuvio.upload", true) && navigator.onLine !== false;

function cloudProfiles() {
  return store
    .profiles()
    .map((p) => p.id)
    .filter((id) => indexOf(id) > 0);
}

function payload(profileId) {
  return {
    profile: indexOf(profileId),
    device: clientId(),
    log: statsEnabled() ? store.readForProfile(profileId, "watchLog", null) : null,
    cwHidden: store.readForProfile(profileId, "cwHidden", {}) || {},
    skip: store.readForProfile(profileId, "autoLibrarySkip", []) || [],
    seen: store.readForProfile(profileId, "episodeSeen", {}) || {}
  };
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

window.addEventListener("nuvio:local", (event) => {
  const profileId = event.detail?.profileId;
  if (!indexOf(profileId) || !enabled()) return;
  dirty.add(profileId);
  if (timer) return;
  const wait = Math.max(PUSH_DELAY_MS, lastPush + MIN_GAP_MS - Date.now());
  timer = setTimeout(() => pushDirty(), wait);
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") pushDirty({ keepalive: true });
});
window.addEventListener("pagehide", () => pushDirty({ keepalive: true }));
