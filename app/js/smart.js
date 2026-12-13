// Smart library and viewing stats (watch time is added up on each device
// and shared between a Nuvio account's devices by services/companionSync.js).
// - Auto-add: a show goes into the Library once enough of its episodes are
//   watched (Settings > Media > Library & Stats). Shows taken out of the
//   Library by hand are left out.
// - Watch time: the player reports seconds watched, kept per day and per
//   title in localStorage for the Stats screen. Nothing here is uploaded.
import { store } from "./store.js";
import { pref } from "./prefs.js";
import { toast } from "./sheet.js";
import { fetchMeta } from "./addons.js";
import { autoLibraryCandidates, addWatchTime, emptyLog, mergeLogs } from "./smartCore.js";

const DAY_MS = 86400000;
const SINCE_KEY = "nuvioTouch.autoLibrarySince";

// Auto-add only looks at shows watched from two weeks before it was first
// switched on, so it doesn't fill the Library with years of history at once.
function autoSince() {
  try {
    let since = Number(localStorage.getItem(SINCE_KEY));
    if (!since) {
      since = Date.now() - 14 * DAY_MS;
      localStorage.setItem(SINCE_KEY, String(since));
    }
    return since;
  } catch (_) {
    return Date.now() - 14 * DAY_MS;
  }
}

export function autoLibraryThreshold() {
  const n = Number(pref("lib.autoAfter", 3));
  return Number.isFinite(n) && n >= 1 ? n : 3;
}

// What we know about a show without loading it: Next Up, Continue Watching
// or the stats log.
function knownShow(id) {
  const next = store.nextUpMap()[id];
  if (next) return next;
  const progress = Object.values(store.progressMap()).find((e) => e.metaId === id);
  if (progress) return progress;
  const t = watchLog().titles?.[id];
  return t ? { name: t.n, poster: t.p, year: t.y } : null;
}

let running = null;
// Adds every show that qualifies. `hint` is the show just watched (its
// metadata is at hand in the player). Returns the names added.
export function runAutoLibrary(hint = null) {
  if (!pref("lib.auto", true) || !store.activeProfileId) return Promise.resolve([]);
  if (running) return running;
  running = (async () => {
    const candidates = autoLibraryCandidates({
      watched: store.watchedSet(),
      info: store.watchedInfo(),
      library: store.library(),
      skip: store.autoLibrarySkip(),
      threshold: autoLibraryThreshold(),
      since: autoSince()
    }).slice(0, 8);
    const added = [];
    for (const c of candidates) {
      let item = hint && hint.id === c.id ? hint : knownShow(c.id);
      if (!item?.name || !item?.poster) {
        try {
          const meta = await fetchMeta("series", c.id);
          if (meta) item = { ...meta, ...(item || {}), poster: item?.poster || meta.poster };
        } catch (_) {
          /* keep what we have */
        }
      }
      if (!item?.name) continue;
      const ok = store.addToLibrary(
        {
          id: c.id,
          type: "series",
          name: item.name,
          poster: item.poster || "",
          background: item.background || "",
          logo: item.logo || "",
          year: item.year || item.releaseInfo || ""
        },
        { autoAdded: true }
      );
      if (ok) added.push(item.name);
    }
    if (added.length === 1) toast(`Added ${added[0]} to your Library`);
    else if (added.length > 1) toast(`Added ${added.length} shows to your Library`);
    return added;
  })().finally(() => {
    running = null;
  });
  return running;
}

// --- Watch time --------------------------------------------------------------
// This device's own log (what the tracker adds to).
function ownWatchLog(profileId) {
  return store.readForProfile(profileId, "watchLog", null) || emptyLog();
}

// Watch time from this device and, for a Nuvio account profile, the other
// devices signed in to it (kept in "watchLogOthers" by companionSync.js).
export function watchLog(profileId = store.activeProfileId) {
  const others = store.readForProfile(profileId, "watchLogOthers", null);
  const list = others && typeof others === "object" ? Object.values(others) : [];
  const own = ownWatchLog(profileId);
  return list.length ? mergeLogs([own, ...list]) : own;
}

export function statsEnabled() {
  return !!pref("stats.on", true);
}

// The player calls tick() on every timeupdate. Normal playback moves a few
// tenths of a second between updates; bigger jumps are seeks and don't count.
export function createWatchTracker(getInfo) {
  const profileId = store.activeProfileId;
  let last = null;
  let pending = 0;
  let lastFlush = Date.now();

  function flush() {
    if (pending < 1 || !profileId || !statsEnabled()) {
      pending = 0;
      return;
    }
    const info = getInfo();
    if (!info?.metaId) {
      pending = 0;
      return;
    }
    const log = addWatchTime(ownWatchLog(profileId), {
      metaId: info.metaId,
      at: Date.now(),
      seconds: pending,
      title: info
    });
    store.saveForProfile(profileId, "watchLog", log);
    store.announceLocal("watchLog", profileId);
    pending = 0;
    lastFlush = Date.now();
  }

  return {
    tick(currentTime, playing) {
      if (!playing) {
        last = null;
        return;
      }
      if (last !== null) {
        const d = currentTime - last;
        if (d > 0 && d <= 3) pending += d;
      }
      last = currentTime;
      if (Date.now() - lastFlush > 30000) flush();
    },
    pause() {
      last = null;
      flush();
    },
    flush
  };
}
