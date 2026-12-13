// "Picked for you" on Home: suggestions from Cloudflare's free AI model, based
// on what you watch most, matched to real titles through TMDB. If the AI isn't
// reachable (or today's free allowance is used up), TMDB's own "more like
// this" for your top shows fills the row instead. Results are kept for a day.
import { h, img } from "../dom.js";
import { store } from "../store.js";
import { rowSection } from "../components.js";
import { tmdbAvailable, searchTmdb, tmdbRecommendations } from "../services/tmdb.js";
import { aiEnabled, getPicks } from "../services/ai.js";
import { tasteList } from "../smartCore.js";
import { watchLog } from "../smart.js";
import { openTmdbTitle } from "./detail.js";

const DAY_MS = 86400000;
const cacheKey = () => `nuvioTouch.aiPicks.${store.activeProfileId}`;

function readCache() {
  try {
    return JSON.parse(localStorage.getItem(cacheKey()) || "null");
  } catch (_) {
    return null;
  }
}

function writeCache(value) {
  try {
    localStorage.setItem(cacheKey(), JSON.stringify(value));
  } catch (_) {
    /* storage full: skip the cache */
  }
}

function knownTitles() {
  const out = [];
  const add = (x) => x?.name && out.push(x);
  store.library().forEach(add);
  Object.values(store.nextUpMap()).forEach(add);
  Object.values(store.progressMap()).forEach(add);
  const titles = watchLog().titles || {};
  Object.values(titles).forEach((t) => t?.n && out.push({ name: t.n }));
  return out;
}

// Runs async jobs a few at a time.
async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i]).catch(() => null);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

async function fromAi(likes, known) {
  const picks = await getPicks({ likes, avoid: known.map((k) => k.name).slice(0, 60) });
  const found = await mapLimit(picks.slice(0, 15), 4, async (p) => {
    const item = await searchTmdb(p.type === "movie" ? "movie" : "tv", p.title, p.year);
    return item ? { ...item, why: p.why } : null;
  });
  return found.filter(Boolean);
}

async function fromTmdb(likes) {
  const out = [];
  for (const like of likes.slice(0, 2)) {
    const hit = await searchTmdb(like.k, like.t, like.y).catch(() => null);
    if (!hit) continue;
    const recs = await tmdbRecommendations(like.k, hit.tmdbId).catch(() => []);
    out.push(...recs.slice(0, 10).map((r) => ({ ...r, why: `Because you watch ${like.t}` })));
  }
  return out;
}

function pickCard(item) {
  return h(
    "button.poster-card.pick-card",
    { type: "button", "aria-label": item.name, onclick: () => openTmdbTitle(item) },
    h(
      "div.poster-frame",
      {},
      img(item.poster || item.background, "poster-img", ""),
      h("span.poster-fallback", {}, item.name)
    ),
    h("div.poster-title", {}, item.name),
    h("div.poster-year.pick-why", {}, item.why || item.year || "")
  );
}

export async function picksSection() {
  if (!aiEnabled() || !tmdbAvailable() || !store.activeProfileId) return null;
  const known = knownTitles();
  const extra = [...Object.values(store.nextUpMap()), ...Object.values(store.progressMap())]
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map((x) => ({ name: x.name, type: x.type, year: x.year }));
  const likes = tasteList({ log: watchLog(), library: store.library(), extra });
  if (likes.length < 2) return null;

  const signature = likes
    .slice(0, 8)
    .map((l) => l.t)
    .join("|");
  const cached = readCache();
  let items =
    cached && cached.sig === signature && Date.now() - cached.at < DAY_MS ? cached.items : null;
  if (!items) {
    try {
      items = await fromAi(likes, known);
    } catch (_) {
      items = [];
    }
    if (items.length < 4) items = [...items, ...(await fromTmdb(likes).catch(() => []))];
    if (items.length) writeCache({ sig: signature, at: Date.now(), items: items.slice(0, 20) });
  }

  const seenNames = new Set(known.map((k) => String(k.name).toLowerCase()));
  const seenIds = new Set();
  const visible = (items || []).filter((item) => {
    const name = String(item.name || "").toLowerCase();
    if (!name || seenNames.has(name) || seenIds.has(item.tmdbId)) return false;
    seenIds.add(item.tmdbId);
    return true;
  });
  if (visible.length < 3) return null;
  const { section, track } = rowSection("Picked for you", { className: "row-picks" });
  visible.slice(0, 15).forEach((item) => track.append(pickCard(item)));
  return section;
}
