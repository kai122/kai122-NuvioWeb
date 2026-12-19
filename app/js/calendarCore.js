// Release calendar: pure helpers (no DOM or storage) so the Node tests in
// scripts/touch can check them. Dates are the device's local days.

const DAY_MS = 86400000;
// Episodes this far back and ahead are kept.
export const BACK_DAYS = 60;
export const AHEAD_DAYS = 365;
// An aired episode you haven't watched is "New" for this long (as the badges).
export const NEW_DAYS = 14;

const pad = (n) => String(n).padStart(2, "0");

// "2026-12-04" for a time, in local time.
export function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Local noon of a day key, for date maths that ignores clock changes.
export function dayNoon(key) {
  const [y, m, d] = String(key).split("-").map(Number);
  return new Date(y, m - 1, d, 12).getTime();
}

// { year, month } moved by delta months (month is 0 to 11).
export function shiftMonth({ year, month }, delta) {
  const total = year * 12 + month + delta;
  return { year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 };
}

// Weeks of a month, Monday first. Days outside the month are null.
// Each day: { key, day }.
export function monthGrid(year, month) {
  const first = new Date(year, month, 1, 12);
  const lead = (first.getDay() + 6) % 7; // Monday = 0
  const count = new Date(year, month + 1, 0, 12).getDate();
  const cells = Array(lead).fill(null);
  for (let day = 1; day <= count; day += 1)
    cells.push({ key: `${year}-${pad(month + 1)}-${pad(day)}`, day });
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

// A show's dated episodes in the window, oldest first, specials left out:
// [{ id, season, episode, t, day, title, thumb }].
export function calendarEpisodes(meta, { now = Date.now() } = {}) {
  const from = now - BACK_DAYS * DAY_MS;
  const to = now + AHEAD_DAYS * DAY_MS;
  const list = [];
  for (const v of meta?.videos || []) {
    if (!v?.id || !(Number(v.season) > 0)) continue;
    const t = new Date(v.released || v.firstAired || "").getTime();
    if (!Number.isFinite(t) || t < from || t > to) continue;
    list.push({
      id: String(v.id),
      season: Number(v.season),
      episode: Number(v.episode ?? v.number) || 0,
      t,
      day: dayKey(t),
      title: String(v.title || v.name || "").slice(0, 120),
      thumb: typeof v.thumbnail === "string" ? v.thumbnail : ""
    });
  }
  return list.sort((a, b) => a.t - b.t || a.season - b.season || a.episode - b.episode);
}

// Map of day key -> episodes that day, in the order given.
export function groupByDay(episodes) {
  const map = new Map();
  for (const ep of episodes || []) {
    if (!map.has(ep.day)) map.set(ep.day, []);
    map.get(ep.day).push(ep);
  }
  return map;
}

// Episodes from today (the whole day) for the next `days` days.
export function upcoming(episodes, { now = Date.now(), days = 60 } = {}) {
  const today = dayKey(now);
  const last = dayKey(now + days * DAY_MS);
  return (episodes || []).filter((ep) => ep.day >= today && ep.day <= last);
}

// "Today", "Tomorrow", "Yesterday" or "In 4 days" (up to two weeks), else "".
export function relativeDay(key, now = Date.now()) {
  const diff = Math.round((dayNoon(key) - dayNoon(dayKey(now))) / DAY_MS);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  if (diff > 1 && diff <= 14) return `In ${diff} days`;
  return "";
}

// "watched", "new" (out in the last two weeks, not watched), "aired" or
// "upcoming".
export function episodeState(ep, { now = Date.now(), watched } = {}) {
  if (ep.t > now) return "upcoming";
  if (watched?.has?.(ep.id)) return "watched";
  return now - ep.t <= NEW_DAYS * DAY_MS ? "new" : "aired";
}

// The shows the calendar follows: Library series first, then series in
// Continue Watching and Next Up. [{ id, name, poster, background, logo }].
export function yourShows({ library = [], continueWatching = [], nextUp = {} } = {}) {
  const shows = new Map();
  const add = (id, item) => {
    if (!id || shows.has(id)) return;
    shows.set(id, {
      id,
      name: item?.name || "",
      poster: item?.poster || "",
      background: item?.background || "",
      logo: item?.logo || "",
      year: item?.year || ""
    });
  };
  for (const item of library) if (item?.type === "series") add(item.id, item);
  for (const entry of continueWatching)
    if (entry?.metaId && (entry.type === "series" || entry.season != null))
      add(entry.metaId, entry);
  for (const [id, entry] of Object.entries(nextUp || {})) add(id, entry);
  return [...shows.values()];
}
