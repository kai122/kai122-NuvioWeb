// "New episode" badges: pure helpers (no DOM or storage) so the Node tests in
// scripts/touch can check them.

const DAY_MS = 86400000;
// An episode counts as new for two weeks after it comes out.
export const NEW_FOR_DAYS = 14;

// The most recent episode that is already out (specials left out):
// { id, season, episode, t, title } or null.
export function latestAired(videos, now = Date.now()) {
  let best = null;
  for (const v of videos || []) {
    if (!v?.id || !(Number(v.season) > 0)) continue;
    const t = new Date(v.released || v.firstAired || "").getTime();
    if (!Number.isFinite(t) || t > now) continue;
    const episode = Number(v.episode ?? v.number) || 0;
    const later =
      !best ||
      t > best.t ||
      (t === best.t &&
        (Number(v.season) > best.season ||
          (Number(v.season) === best.season && episode > best.episode)));
    if (later)
      best = {
        id: String(v.id),
        season: Number(v.season),
        episode,
        t,
        title: String(v.title || v.name || "").slice(0, 120)
      };
  }
  return best;
}

// Whether a show's latest episode should carry a "New" badge: out in the last
// two weeks, not watched, and out since you last opened the show.
export function isNewEpisode(latest, { watched, seenAt = 0, now = Date.now() } = {}) {
  if (!latest?.id || !Number.isFinite(latest.t)) return false;
  if (now - latest.t > NEW_FOR_DAYS * DAY_MS || latest.t > now) return false;
  if (watched?.has?.(latest.id)) return false;
  return !(Number(seenAt) >= latest.t);
}

// Library series with a new episode, newest first:
// [{ show, latest }] where show is the Library item.
export function newEpisodes({ library = [], cache = {}, watched, seen = {}, now = Date.now() }) {
  return library
    .filter((item) => item?.type === "series" && cache[item.id])
    .map((show) => ({ show, latest: cache[show.id] }))
    .filter(({ show, latest }) => isNewEpisode(latest, { watched, seenAt: seen[show.id], now }))
    .sort((a, b) => b.latest.t - a.latest.t);
}

export function episodeLabel(latest) {
  return latest ? `S${latest.season} E${latest.episode}` : "";
}
