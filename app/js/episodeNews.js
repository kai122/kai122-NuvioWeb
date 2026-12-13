// "New episode" badges for the shows in your Library: a count on the Library
// tab and a "New · S2 E5" tag on the show's poster. A badge goes away when
// you open the show or watch that episode.
//
// The app checks each saved show's episode list when it opens and when you
// come back to it, at most every few hours, and remembers the result, so the
// badges also show with no internet. Opening a show clears it on your other
// devices too, through sync (services/companionSync.js).
import { store } from "./store.js";
import { pref } from "./prefs.js";
import { fetchMeta } from "./addons.js";
import { latestAired, newEpisodes, isNewEpisode } from "./newsCore.js";

const REFRESH_MS = 6 * 60 * 60 * 1000;
const MAX_SHOWS = 40;

export const badgesOn = () => !!pref("lib.newBadges", true);

function announce() {
  try {
    window.dispatchEvent(new CustomEvent("nuvio:news"));
  } catch (_) {
    /* ignore */
  }
}

export function newsCache(profileId = store.activeProfileId) {
  return store.readForProfile(profileId, "episodeNews", {}) || {};
}

export function seenShows(profileId = store.activeProfileId) {
  return store.readForProfile(profileId, "episodeSeen", {}) || {};
}

// [{ show, latest }] for the active profile (empty when badges are off).
export function newEpisodeList() {
  if (!badgesOn() || !store.activeProfileId) return [];
  return newEpisodes({
    library: store.library(),
    cache: newsCache(),
    watched: store.watchedSet(),
    seen: seenShows()
  });
}

// The new episode of one show, or null.
export function newEpisodeOf(showId) {
  if (!badgesOn() || !store.activeProfileId) return null;
  const latest = newsCache()[showId];
  return isNewEpisode(latest, { watched: store.watchedSet(), seenAt: seenShows()[showId] })
    ? latest
    : null;
}

// Opening a show counts as having seen its news.
export function markShowSeen(showId) {
  const profileId = store.activeProfileId;
  if (!profileId || !showId || !newsCache(profileId)[showId]) return;
  const seen = seenShows(profileId);
  seen[showId] = Date.now();
  // Keep it small: only shows that still have an entry.
  const cache = newsCache(profileId);
  for (const id of Object.keys(seen)) if (!cache[id]) delete seen[id];
  store.saveForProfile(profileId, "episodeSeen", seen);
  store.announceLocal("episodeSeen", profileId);
  announce();
}

let running = null;
// Looks up the latest episode of each saved show (those not checked in the
// last few hours, or all with force). Resolves to the new-episode list.
export function refreshEpisodeNews({ force = false } = {}) {
  const profileId = store.activeProfileId;
  // The launch-time alerts (services/alerts.js) use these lookups too.
  if (!profileId || (!badgesOn() && !pref("notif.episodes", false))) return Promise.resolve([]);
  if (running) return running;
  running = (async () => {
    const shows = store
      .library()
      .filter((item) => item?.type === "series" && item.id)
      .slice(0, MAX_SHOWS);
    const cache = newsCache(profileId);
    const now = Date.now();
    const due = shows.filter((s) => force || !(now - (cache[s.id]?.checkedAt || 0) < REFRESH_MS));
    let changed = false;
    const work = [...due];
    const runOne = async () => {
      while (work.length) {
        const show = work.shift();
        try {
          const meta = await fetchMeta("series", show.id);
          if (!meta) continue;
          const latest = latestAired(meta.videos);
          cache[show.id] = latest
            ? { ...latest, checkedAt: Date.now() }
            : { id: "", t: 0, checkedAt: Date.now() };
          changed = true;
        } catch (_) {
          /* offline or the add-on failed: keep what we had */
        }
      }
    };
    await Promise.all([runOne(), runOne(), runOne(), runOne()]);
    // Shows no longer in the Library are forgotten.
    const ids = new Set(shows.map((s) => s.id));
    for (const id of Object.keys(cache)) {
      if (!ids.has(id)) {
        delete cache[id];
        changed = true;
      }
    }
    if (changed) {
      store.saveForProfile(profileId, "episodeNews", cache);
      announce();
    }
    return newEpisodeList();
  })().finally(() => {
    running = null;
  });
  return running;
}
