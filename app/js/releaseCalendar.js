// Release calendar data: the dated episodes of your shows (the Library's
// series and the ones you're watching), looked up in the add-ons' episode
// lists and saved on the device, so the calendar also opens with no internet.
//
// The lookups run when the Calendar opens, at most every few hours per show.
// The add-on answers are cached in memory (addons.js), so the "New episode"
// badges and this share them.
import { store } from "./store.js";
import { fetchMeta } from "./addons.js";
import { calendarEpisodes, yourShows } from "./calendarCore.js";

const REFRESH_MS = 6 * 60 * 60 * 1000;
const MAX_SHOWS = 60;
// Daily shows have hundreds of dated episodes: keep the latest ones.
const MAX_EPISODES = 150;
const KEY = "releaseCalendar";

function announce() {
  try {
    window.dispatchEvent(new CustomEvent("nuvio:calendar"));
  } catch (_) {
    /* ignore */
  }
}

export function calendarShows() {
  return yourShows({
    library: store.library(),
    continueWatching: store.continueWatching(),
    nextUp: store.nextUpMap()
  }).slice(0, MAX_SHOWS);
}

function cache(profileId = store.activeProfileId) {
  return store.readForProfile(profileId, KEY, {}) || {};
}

// Every saved episode of your shows, oldest first, each with its show:
// [{ id, season, episode, t, day, title, thumb, show }].
export function calendarEntries() {
  if (!store.activeProfileId) return [];
  const saved = cache();
  const list = [];
  for (const show of calendarShows()) {
    const entry = saved[show.id];
    if (!entry?.eps) continue;
    const merged = {
      ...show,
      name: show.name || entry.name || "",
      poster: show.poster || entry.poster || "",
      background: show.background || entry.background || "",
      logo: show.logo || entry.logo || ""
    };
    for (const ep of entry.eps) list.push({ ...ep, show: merged });
  }
  return list.sort((a, b) => a.t - b.t || a.show.name.localeCompare(b.show.name));
}

let running = null;
// Whether a lookup is running (the page shows a spinner).
export const calendarBusy = () => !!running;

// Looks up the shows not checked in the last few hours (all with force).
export function refreshCalendar({ force = false } = {}) {
  const profileId = store.activeProfileId;
  if (!profileId) return Promise.resolve([]);
  if (running) return running;
  running = (async () => {
    const shows = calendarShows();
    const saved = cache(profileId);
    const now = Date.now();
    const due = shows.filter((s) => force || !(now - (saved[s.id]?.checkedAt || 0) < REFRESH_MS));
    let changed = false;
    const work = [...due];
    const runOne = async () => {
      while (work.length) {
        const show = work.shift();
        try {
          const meta = await fetchMeta("series", show.id);
          if (!meta) {
            // No add-on knows this show: don't ask again for a while.
            saved[show.id] = { checkedAt: Date.now(), eps: [] };
            changed = true;
            continue;
          }
          saved[show.id] = {
            checkedAt: Date.now(),
            name: meta.name || show.name || "",
            poster: meta.poster || "",
            background: meta.background || "",
            logo: meta.logo || "",
            eps: calendarEpisodes(meta).slice(-MAX_EPISODES)
          };
          changed = true;
          // Show what's found so far on a slow connection.
          if (work.length % 8 === 0) {
            store.saveForProfile(profileId, KEY, saved);
            announce();
          }
        } catch (_) {
          /* offline or the add-on failed: keep what we had */
        }
      }
    };
    await Promise.all([runOne(), runOne(), runOne(), runOne()]);
    // Shows you no longer follow are forgotten.
    const ids = new Set(shows.map((s) => s.id));
    for (const id of Object.keys(saved)) {
      if (!ids.has(id)) {
        delete saved[id];
        changed = true;
      }
    }
    if (changed) store.saveForProfile(profileId, KEY, saved);
    announce();
    return calendarEntries();
  })().finally(() => {
    running = null;
  });
  return running;
}
