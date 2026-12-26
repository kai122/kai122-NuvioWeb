// Pure helpers for the "smart" features: auto-adding shows to the Library,
// hiding entries from Continue Watching, and the viewing stats. No DOM or
// storage here, so they can be tested in Node (scripts/touch/smart.test.mjs).

const DAY_MS = 86400000;
const KEEP_DAYS = 400;

// Watched episodes per show, from the watched list and its details
// (store.watchedInfo: id -> { contentId, type, season, episode, at }).
export function episodesByShow(watched, info) {
  const ids = watched instanceof Set ? watched : new Set(watched || []);
  const shows = new Map(); // contentId -> { count, lastAt }
  for (const [id, i] of Object.entries(info || {})) {
    if (!i || !ids.has(id) || !i.contentId || !(Number(i.episode) > 0)) continue;
    if (Number(i.season) === 0) continue; // specials don't count
    const cur = shows.get(i.contentId) || { count: 0, lastAt: 0 };
    cur.count += 1;
    cur.lastAt = Math.max(cur.lastAt, Number(i.at) || 0);
    shows.set(i.contentId, cur);
  }
  return shows;
}

// Shows that should go into the Library: watched at least `threshold`
// episodes, watched something since `since` (so turning the feature on
// doesn't pour years of history in at once), not saved already and not
// removed from the Library by hand before.
export function autoLibraryCandidates({
  watched,
  info,
  library = [],
  skip = [],
  threshold = 3,
  since = 0
}) {
  const saved = new Set(library.map((x) => x && x.id));
  const skipped = new Set(skip);
  const out = [];
  for (const [id, show] of episodesByShow(watched, info)) {
    if (show.count < threshold || show.lastAt < since) continue;
    if (saved.has(id) || skipped.has(id)) continue;
    out.push({ id, count: show.count, lastAt: show.lastAt });
  }
  return out.sort((a, b) => b.lastAt - a.lastAt);
}

// Continue Watching entries the user removed stay hidden until something
// newer happens for that title (a new episode watched or played).
export function isHidden(entry, hidden) {
  const key = entry?.metaId || entry?.videoId;
  const at = key ? hidden?.[key] : 0;
  return !!at && (Number(entry.updatedAt) || 0) <= at;
}

export function localDay(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function emptyLog() {
  return { v: 1, days: {}, hours: new Array(24).fill(0), titles: {} };
}

// Adds watched seconds to the log (days -> total and per title, plus hour
// of day). `title` is kept so stats can show names, posters and genres.
export function addWatchTime(log, { metaId, at, seconds, title }) {
  const next = log && log.v === 1 ? log : emptyLog();
  const secs = Math.max(0, Math.min(Number(seconds) || 0, 3600));
  if (!secs || !metaId) return next;
  const day = localDay(at);
  const bucket = next.days[day] || (next.days[day] = { s: 0, t: {} });
  bucket.s += secs;
  bucket.t[metaId] = (bucket.t[metaId] || 0) + secs;
  const hour = new Date(at).getHours();
  if (!Array.isArray(next.hours) || next.hours.length !== 24) next.hours = new Array(24).fill(0);
  next.hours[hour] += secs;
  if (title) {
    const old = next.titles[metaId] || {};
    next.titles[metaId] = {
      n: String(title.name || old.n || "").slice(0, 120),
      ty: title.type || old.ty || "",
      p: title.poster || old.p || "",
      y: String(title.year || old.y || ""),
      g: (Array.isArray(title.genres) && title.genres.length ? title.genres : old.g || [])
        .map(String)
        .slice(0, 6)
    };
  }
  // Drop days older than about a year.
  const cutoff = localDay(at - KEEP_DAYS * DAY_MS);
  for (const key of Object.keys(next.days)) if (key < cutoff) delete next.days[key];
  return next;
}

// Adds up watch logs from several devices (the first one's title details
// win when two have the same title).
export function mergeLogs(logs) {
  const out = emptyLog();
  for (const log of logs || []) {
    if (!log || log.v !== 1) continue;
    for (const [day, bucket] of Object.entries(log.days || {})) {
      const into = out.days[day] || (out.days[day] = { s: 0, t: {} });
      into.s += Number(bucket?.s) || 0;
      for (const [id, s] of Object.entries(bucket?.t || {}))
        into.t[id] = (into.t[id] || 0) + (Number(s) || 0);
    }
    if (Array.isArray(log.hours))
      for (let i = 0; i < 24; i += 1) out.hours[i] += Number(log.hours[i]) || 0;
    for (const [id, title] of Object.entries(log.titles || {}))
      if (!out.titles[id]?.n && title) out.titles[id] = title;
  }
  return out;
}

function sumDays(log, fromMs, toMs) {
  const from = localDay(fromMs);
  const to = localDay(toMs);
  let total = 0;
  const byTitle = {};
  for (const [day, bucket] of Object.entries(log.days || {})) {
    if (day < from || day > to) continue;
    total += bucket.s || 0;
    for (const [id, s] of Object.entries(bucket.t || {})) byTitle[id] = (byTitle[id] || 0) + s;
  }
  return { total, byTitle };
}

// Everything the Stats screen shows. `now` is a timestamp.
export function summarize({ log, info = {}, watched = [], now = Date.now() }) {
  const safeLog = log && log.v === 1 ? log : emptyLog();
  const ids = watched instanceof Set ? watched : new Set(watched || []);
  const week = sumDays(safeLog, now - 6 * DAY_MS, now);
  const month = sumDays(safeLog, now - 29 * DAY_MS, now);
  const all = sumDays(safeLog, 0, now);

  const titleOf = (id) => safeLog.titles?.[id] || {};
  const topShows = Object.entries(month.byTitle)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([id, seconds]) => ({
      id,
      seconds,
      name: titleOf(id).n || id,
      poster: titleOf(id).p || "",
      type: titleOf(id).ty || ""
    }));

  const genreTime = {};
  for (const [id, s] of Object.entries(month.byTitle))
    for (const g of titleOf(id).g || []) genreTime[g] = (genreTime[g] || 0) + s;
  const genreTotal = Object.values(genreTime).reduce((a, b) => a + b, 0);
  const genres = Object.entries(genreTime)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, s]) => ({ name, share: genreTotal ? s / genreTotal : 0 }));

  const hours = Array.isArray(safeLog.hours) ? safeLog.hours : [];
  const partSum = (from, to) => hours.slice(from, to).reduce((a, b) => a + (b || 0), 0);
  const parts = [
    { name: "Morning", seconds: partSum(5, 12) },
    { name: "Afternoon", seconds: partSum(12, 17) },
    { name: "Evening", seconds: partSum(17, 22) },
    { name: "Late night", seconds: partSum(22, 24) + partSum(0, 5) }
  ];

  const last14 = [];
  for (let i = 13; i >= 0; i -= 1) {
    const day = localDay(now - i * DAY_MS);
    last14.push({ day, seconds: safeLog.days?.[day]?.s || 0 });
  }

  // Days in a row with something watched, ending today or yesterday.
  let streak = 0;
  for (let i = 0; i < KEEP_DAYS; i += 1) {
    const s = safeLog.days?.[localDay(now - i * DAY_MS)]?.s || 0;
    if (s >= 60) streak += 1;
    else if (i === 0) continue;
    else break;
  }

  const since = now - 30 * DAY_MS;
  let episodes = 0;
  let movies = 0;
  for (const [id, i] of Object.entries(info)) {
    if (!ids.has(id) || !i || !(Number(i.at) >= since)) continue;
    if (Number(i.episode) > 0) episodes += 1;
    else if (i.type === "movie") movies += 1;
  }

  const firstDay = Object.keys(safeLog.days || {}).sort()[0] || "";
  return {
    weekSeconds: week.total,
    monthSeconds: month.total,
    allSeconds: all.total,
    topShows,
    genres,
    parts,
    last14,
    streak,
    episodes30: episodes,
    movies30: movies,
    trackingSince: firstDay
  };
}

export function formatDuration(seconds) {
  const mins = Math.round((Number(seconds) || 0) / 60);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

// What the AI picks are based on: a short list of titles the user is into,
// most-watched first. Only names, years and kinds go out, nothing else.
export function tasteList({ log, library = [], extra = [], limit = 15 }) {
  const safeLog = log && log.v === 1 ? log : emptyLog();
  const byTitle = sumDays(safeLog, 0, Date.now()).byTitle;
  const out = [];
  const seen = new Set();
  const push = (name, type, year) => {
    const n = String(name || "").trim();
    const key = n.toLowerCase();
    if (!n || seen.has(key) || out.length >= limit) return;
    seen.add(key);
    out.push({ t: n.slice(0, 100), k: type === "series" ? "tv" : "movie", y: String(year || "") });
  };
  Object.entries(byTitle)
    .sort((a, b) => b[1] - a[1])
    .forEach(([id]) => {
      const t = safeLog.titles?.[id];
      if (t) push(t.n, t.ty, t.y);
    });
  extra.forEach((x) => push(x.name, x.type, x.year));
  library.forEach((x) => push(x.name, x.type, x.year));
  return out;
}

// Picks stay for a day unless what you watch has really changed: most of the
// shows they were based on (up to 8, in any order) are still among your top
// ones. Swapping between two shows reorders Continue Watching, which alone
// shouldn't spend the AI's small shared daily allowance.
export function picksStillFit(cached, names, now = Date.now()) {
  if (!cached || !Array.isArray(cached.items) || now - (cached.at || 0) >= DAY_MS) return false;
  const before = new Set(Array.isArray(cached.names) ? cached.names : []);
  if (!before.size) return false;
  const shared = names.filter((n) => before.has(n)).length;
  return shared >= Math.min(6, Math.max(names.length, before.size));
}
