// Sync helper for the Nuvio touch app (Cloudflare Worker).
//
// The Nuvio account already keeps the Library, Continue Watching and watched
// history in step between devices. This worker keeps the few things it
// doesn't, for the same account:
// - the watch time for the Stats page (one log per device, added up in the app),
// - Continue Watching cards removed by hand,
// - shows taken out of the Library by hand (so auto-add leaves them out),
// - when each show's new episodes were last seen (for the "New" badges),
// - the Live tab's playlists (the whole list, latest change wins),
// - the app's settings ({ key: [value, changedAt] }, latest change per key).
//
// - POST /sync  { profile, device, log, cwHidden, skip, seen, live?, prefs? }
//   with "Authorization: Bearer <Nuvio access token>"
//   -> { devices: { id: { log, at } }, cwHidden, skip, seen, live, prefs }
//   merges what the device sends into what's stored and returns the result.
// - POST /cast/send  { profile, device, name, playback, startAt }
//   -> { ok: true, tv }  "Play on TV": the iPad leaves one stream for the TV.
//   tv says whether a TV on the account and profile asked in the last 15 s.
// - POST /cast/poll  { profile, device, name } -> { item: { id, startAt, playback } | null }
//   a TV asks every few seconds and gets the newest item it hasn't taken.
// - POST /cast/now  { profile, device, name, position, duration, playing, playback }
//   or { profile, device, stopped: true } -> { ok: true, handedTo? }
//   "Continue here": a device playing something says where it is (every few
//   seconds while the player is open). handedTo, once, names the device
//   that took over, so this one can pause.
// - POST /cast/peek  { profile, device, name } -> { now: summary | null }
//   what another device on the profile is watching, without the link.
//   /cast/poll answers include the same "now" for the TV, when there is one.
// - POST /cast/take  { profile, device, name } -> { item: { startAt, playback } | null }
//   takes it over at the live position.
// - GET /health -> "ok"
//
// Play on TV is kept in a Durable Object (CastRoom), one per account, because
// KV reads can lag by up to a minute. Items hold a stream link, which may have
// a debrid key in it, so they last at most 120 s and are never echoed in
// errors or logs.
//
// The token is checked with the Nuvio account server, and the data is stored
// under that account's user id, so each account only ever sees its own.
// Stored in the existing "nuvio-relay-log" KV namespace, keys "sync:...".

const ALLOWED_ORIGINS = [
  /^https:\/\/kai122\.github\.io$/,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/
];
const NUVIO_BASE = "https://api.nuvio.tv";
const MAX_BODY = 600000;
const MAX_DEVICES = 8;
const MAX_DAYS = 420;
const MAX_TITLES = 3000;
const MAX_HIDDEN = 300;
const MAX_SKIP = 500;
const MAX_SEEN = 500;
const MAX_PLAYLISTS = 30;
const MAX_PREFS = 200;
const MAX_PREF_VALUE = 4000;
const PER_MINUTE = 20;
const TOKEN_CACHE_MS = 10 * 60 * 1000;
// The TV asks every 3 s and a playing device reports every 10 s, often from
// the same home network (one IP), so this allows for a few devices at once.
const CAST_PER_MINUTE = 120;
const MAX_CAST_BODY = 20000;
const CAST_TTL_MS = 120000;
const MAX_CAST_ITEMS = 5;
const MAX_TVS = 8;
const TV_SEEN_MS = 15000;
const TV_SAVE_MS = 10000;
// A device's "now playing" record is shown for this long after its last
// report (a player that's open reports at least every 30 s, even paused).
export const NOW_STALE_MS = 180000;
const NOW_SAVE_MS = 20000; // a routine report reaches storage at least this often
const TAKE_HOLD_MS = 30000;

const recent = new Map(); // ip -> { minute, count }
const recentCast = new Map(); // ip -> { minute, count }, for /cast/*
const tokens = new Map(); // token hash -> { user, until }

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin"
  };
}

function json(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(origin ? corsHeaders(origin) : {})
    }
  });
}

function allowedOrigin(request) {
  const origin = request.headers.get("Origin") || "";
  return ALLOWED_ORIGINS.some((re) => re.test(origin)) ? origin : "";
}

function overBrake(ip, map = recent, limit = PER_MINUTE) {
  const minute = Math.floor(Date.now() / 60000);
  const seen = map.get(ip);
  if (!seen || seen.minute !== minute) {
    if (map.size > 1000) map.clear();
    map.set(ip, { minute, count: 1 });
    return false;
  }
  seen.count += 1;
  return seen.count > limit;
}

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v, max = 1e12) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0;
};
const str = (v, max) => String(v ?? "").slice(0, max);
const idOk = (k) => typeof k === "string" && k.length > 0 && k.length <= 200;

// --- Cleaning what comes in ----------------------------------------------------

// A device's watch log, in the app's format (smartCore.js):
// { v: 1, days: { "YYYY-MM-DD": { s, t: { id: seconds } } }, hours: [24], titles }
export function cleanLog(log) {
  if (!isObject(log) || log.v !== 1) return null;
  const days = {};
  const dayKeys = Object.keys(isObject(log.days) ? log.days : {})
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort()
    .slice(-MAX_DAYS);
  for (const day of dayKeys) {
    const b = log.days[day];
    if (!isObject(b)) continue;
    const t = {};
    for (const [id, s] of Object.entries(isObject(b.t) ? b.t : {}).slice(0, 60)) {
      if (idOk(id) && num(s, 86400)) t[id] = num(s, 86400);
    }
    days[day] = { s: num(b.s, 86400), t };
  }
  const hours = new Array(24).fill(0);
  if (Array.isArray(log.hours)) for (let i = 0; i < 24; i += 1) hours[i] = num(log.hours[i]);
  const titles = {};
  for (const [id, t] of Object.entries(isObject(log.titles) ? log.titles : {}).slice(
    0,
    MAX_TITLES
  )) {
    if (!idOk(id) || !isObject(t)) continue;
    titles[id] = {
      n: str(t.n, 120),
      ty: str(t.ty, 20),
      p: /^https:\/\//.test(t.p || "") ? str(t.p, 400) : "",
      y: str(t.y, 12),
      g: (Array.isArray(t.g) ? t.g : []).slice(0, 6).map((g) => str(g, 40))
    };
  }
  return { v: 1, days, hours, titles };
}

function cleanTimes(map, max) {
  const out = {};
  if (!isObject(map)) return out;
  for (const [k, v] of Object.entries(map)) if (idOk(k) && num(v)) out[k] = num(v);
  return newest(out, max);
}

function newest(map, max) {
  const keys = Object.keys(map);
  if (keys.length <= max) return map;
  const out = {};
  for (const k of keys.sort((a, b) => map[b] - map[a]).slice(0, max)) out[k] = map[k];
  return out;
}

function cleanList(list, max) {
  return Array.isArray(list) ? [...new Set(list.filter(idOk))].slice(0, max) : [];
}

const webLink = (v) => typeof v === "string" && v.length <= 2000 && /^https?:\/\//i.test(v);

// The Live tab's playlists: { lists: [{ name, url, guide }], at }, or null.
export function cleanLive(live) {
  if (!isObject(live) || !Array.isArray(live.lists) || !num(live.at)) return null;
  const lists = live.lists
    .filter((l) => isObject(l) && webLink(l.url))
    .slice(0, MAX_PLAYLISTS)
    .map((l) => ({ name: str(l.name, 60), url: l.url, guide: webLink(l.guide) ? l.guide : "" }));
  return { lists, at: num(live.at) };
}

// Settings: { key: [value, changedAt] }. Values are plain JSON (null means
// "back to the default"); anything large or oddly named is left out.
export function cleanPrefs(prefs) {
  const out = {};
  if (!isObject(prefs)) return out;
  for (const [key, entry] of Object.entries(prefs).slice(0, MAX_PREFS)) {
    if (!/^[\w.]{1,60}$/.test(key) || !Array.isArray(entry) || !num(entry[1])) continue;
    const value = entry[0];
    let text;
    try {
      text = JSON.stringify(value === undefined ? null : value);
    } catch (_) {
      continue;
    }
    if (text.length > MAX_PREF_VALUE) continue;
    out[key] = [JSON.parse(text), num(entry[1])];
  }
  return out;
}

function laterPrefs(a, b) {
  const out = { ...a };
  for (const [k, entry] of Object.entries(b)) if (!(out[k]?.[1] >= entry[1])) out[k] = entry;
  const keys = Object.keys(out);
  if (keys.length <= MAX_PREFS) return out;
  const kept = {};
  for (const k of keys.sort((x, y) => out[y][1] - out[x][1]).slice(0, MAX_PREFS)) kept[k] = out[k];
  return kept;
}

// --- Merging --------------------------------------------------------------------

export function emptyDoc() {
  return { v: 1, devices: {}, cwHidden: {}, skip: [], seen: {} };
}

function laterOf(a, b, max) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) if (!(out[k] >= v)) out[k] = v;
  return newest(out, max);
}

// Merges one device's upload into the stored document. The device's own log
// replaces its old one; the rest is joined (latest time wins, lists combine).
export function mergeDoc(stored, upload, now = Date.now()) {
  const base = isObject(stored) && stored.v === 1 ? stored : emptyDoc();
  const next = {
    v: 1,
    devices: { ...(isObject(base.devices) ? base.devices : {}) },
    cwHidden: laterOf(cleanTimes(base.cwHidden, MAX_HIDDEN), upload.cwHidden, MAX_HIDDEN),
    skip: cleanList([...upload.skip, ...cleanList(base.skip, MAX_SKIP)], MAX_SKIP),
    seen: laterOf(cleanTimes(base.seen, MAX_SEEN), upload.seen, MAX_SEEN)
  };
  const storedLive = cleanLive(base.live);
  const live = upload.live && !(storedLive?.at >= upload.live.at) ? upload.live : storedLive;
  if (live) next.live = live;
  const prefs = laterPrefs(cleanPrefs(base.prefs), upload.prefs || {});
  if (Object.keys(prefs).length) next.prefs = prefs;
  if (upload.log) next.devices[upload.device] = { log: upload.log, at: now };
  const ids = Object.keys(next.devices).sort(
    (a, b) => (next.devices[b]?.at || 0) - (next.devices[a]?.at || 0)
  );
  for (const id of ids.slice(MAX_DEVICES)) delete next.devices[id];
  return next;
}

export function checkUpload(body) {
  if (!isObject(body)) return { error: "Send a JSON object." };
  const profile = Number(body.profile);
  if (!Number.isInteger(profile) || profile < 1 || profile > 50)
    return { error: "Unknown profile." };
  const device = String(body.device || "");
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(device)) return { error: "Unknown device." };
  return {
    upload: {
      profile,
      device,
      log: body.log == null ? null : cleanLog(body.log),
      cwHidden: cleanTimes(body.cwHidden, MAX_HIDDEN),
      skip: cleanList(body.skip, MAX_SKIP),
      seen: cleanTimes(body.seen, MAX_SEEN),
      live: cleanLive(body.live),
      prefs: cleanPrefs(body.prefs)
    }
  };
}

// --- Who is asking ----------------------------------------------------------------

async function hashOf(text) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Returns the account's user id, "" for a token the Nuvio server refuses, or
// throws when the Nuvio server can't be asked.
async function userOf(token, env) {
  const key = await hashOf(token);
  const cached = tokens.get(key);
  if (cached && cached.until > Date.now()) return cached.user;
  const base = env.NUVIO_BASE || NUVIO_BASE;
  const res = await fetch(`${base}/auth/v1/user`, {
    headers: { apikey: env.NUVIO_KEY || "", Authorization: `Bearer ${token}` }
  });
  if (res.status === 401 || res.status === 403) return "";
  if (!res.ok) throw new Error(`auth ${res.status}`);
  const data = await res.json().catch(() => null);
  const user = typeof data?.id === "string" && /^[A-Za-z0-9-]{8,64}$/.test(data.id) ? data.id : "";
  if (!user) throw new Error("auth answer without an id");
  if (tokens.size > 500) tokens.clear();
  tokens.set(key, { user, until: Date.now() + TOKEN_CACHE_MS });
  return user;
}

// --- Play on TV -------------------------------------------------------------------

const PLAYBACK_TEXT = {
  name: 200,
  type: 20,
  id: 200,
  videoId: 200,
  streamTitle: 300,
  addonName: 100,
  bingeGroup: 200,
  filename: 300
};

function checkWho(body) {
  const profile = Number(body.profile);
  if (!Number.isInteger(profile) || profile < 1 || profile > 50)
    return { error: "Unknown profile." };
  const device = String(body.device || "");
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(device)) return { error: "Unknown device." };
  return { profile, device, name: str(body.name, 40) };
}

function cleanPlayback(p) {
  if (!isObject(p)) return null;
  const url = typeof p.url === "string" ? p.url : "";
  if (!/^https?:\/\//i.test(url) || url.length > 4000) return null;
  const out = { url };
  for (const [k, max] of Object.entries(PLAYBACK_TEXT)) {
    if (p[k] != null && typeof p[k] !== "object") out[k] = str(p[k], max);
  }
  for (const k of ["season", "episode"]) {
    if (Number.isInteger(p[k]) && p[k] >= 0 && p[k] <= 10000) out[k] = p[k];
  }
  if (typeof p.poster === "string" && /^https:\/\//i.test(p.poster) && p.poster.length <= 400)
    out.poster = p.poster;
  return out;
}

// What the iPad sends to "Play on TV". Only known fields are kept.
export function cleanCast(body) {
  if (!isObject(body)) return { error: "Send a JSON object." };
  const who = checkWho(body);
  if (who.error) return who;
  const playback = cleanPlayback(body.playback);
  if (!playback) return { error: "Nothing to play." };
  const at = Number(body.startAt);
  const startAt = Number.isFinite(at) && at > 0 ? Math.min(at, 86400) : 0;
  return { item: { ...who, startAt, playback } };
}

// What a TV sends when it asks for something to play.
export function cleanPoll(body) {
  if (!isObject(body)) return { error: "Send a JSON object." };
  const who = checkWho(body);
  return who.error ? who : { poll: who };
}

function roomOf(room) {
  const ok = isObject(room) && room.v === 1;
  return {
    v: 1,
    items: ok && Array.isArray(room.items) ? room.items.filter(isObject) : [],
    tvs: ok && isObject(room.tvs) ? { ...room.tvs } : {},
    now: ok && isObject(room.now) ? { ...room.now } : {},
    handoffs: ok && isObject(room.handoffs) ? { ...room.handoffs } : {},
    stops: ok && isObject(room.stops) ? { ...room.stops } : {}
  };
}

const fresh = (it, now) => now - (Number(it.at) || 0) <= CAST_TTL_MS;

const freshNow = (rec, now) => isObject(rec) && now - (Number(rec.at) || 0) <= NOW_STALE_MS;

// Drops items older than 120 s, and "now playing" records, handoff notes
// and stopped-player notes that have gone quiet for 3 minutes (the records
// hold a stream link).
export function castPrune(room, now) {
  const r = roomOf(room);
  const keep = (map) =>
    Object.fromEntries(Object.entries(map).filter(([, rec]) => freshNow(rec, now)));
  return {
    ...r,
    items: r.items.filter((it) => fresh(it, now)),
    now: keep(r.now),
    handoffs: keep(r.handoffs),
    stops: keep(r.stops)
  };
}

// --- Continue here ----------------------------------------------------------------

// What a playing device reports. Only known fields are kept.
export function cleanNow(body) {
  if (!isObject(body)) return { error: "Send a JSON object." };
  const who = checkWho(body);
  if (who.error) return who;
  // One id per open player, so a note or a stop meant for an old player on
  // this device never reaches a new one.
  const session = /^[A-Za-z0-9_-]{6,40}$/.test(String(body.session || ""))
    ? String(body.session)
    : "";
  if (body.stopped === true) return { now: { ...who, session, stopped: true } };
  const playback = cleanPlayback(body.playback);
  if (!playback) return { error: "Nothing to play." };
  const position = Number(body.position);
  if (!Number.isFinite(position) || position < 0 || position > 86400)
    return { error: "Unknown position." };
  const length = Number(body.duration);
  const duration = Number.isFinite(length) && length > 0 ? Math.min(length, 86400) : 0;
  return {
    now: { ...who, session, position, duration, playing: body.playing === true, playback }
  };
}

// Where the record's playback is now: it moves on while playing.
function livePosition(rec, now) {
  const moved = rec.playing ? (now - (Number(rec.at) || 0)) / 1000 : 0;
  const at = Number(rec.position) + Math.max(0, moved);
  return rec.duration > 0 ? Math.min(at, rec.duration) : at;
}

// A device's report. A device that was taken over hears so once (handedTo)
// and its report is set aside. A paused device doesn't replace another one
// that's playing, and a stop only clears the device's own record.
export function nowReport(room, report, now) {
  const r = castPrune(room, now);
  const handoff = r.handoffs[report.device];
  if (handoff && (handoff.session || "") === (report.session || "")) {
    delete r.handoffs[report.device];
    return { room: r, handedTo: handoff.to };
  }
  const key = String(report.profile);
  const cur = r.now[key];
  // Any player on the record's own device may update it (a new player
  // after a reload, or the taker's player after a takeover). Only the player
  // that wrote it, or any when a take left it open, may clear it.
  const mine = !cur || cur.device === report.device;
  if (report.stopped) {
    const own = !cur?.session || cur.session === (report.session || "");
    if (cur && mine && own) delete r.now[key];
    // A report sent just before the stop can arrive after it; remember the
    // stop so that report doesn't bring the record (and the banner) back.
    if (report.session) r.stops[report.device] = { at: now, session: report.session };
    return { room: r };
  }
  const stop = r.stops[report.device];
  if (stop && report.session && stop.session === report.session) return { room: r };
  if (!mine) {
    // A paused device doesn't replace one that's playing, and for 30 s
    // after a takeover the taker keeps it (the old device may not have
    // heard yet).
    if (cur.playing && !report.playing) return { room: r };
    if (now - (Number(cur.takenAt) || 0) < TAKE_HOLD_MS) return { room: r };
  }
  r.now[key] = {
    at: now,
    device: report.device,
    session: report.session || "",
    name: report.name,
    position: report.position,
    duration: report.duration,
    playing: report.playing,
    playback: report.playback,
    // The hold runs 30 s from the takeover, not from the taker's first report.
    ...(mine && cur?.takenAt ? { takenAt: cur.takenAt } : {})
  };
  return { room: r };
}

// True when two rooms differ only in the playing record's "at" (a routine
// report of the same thing a little later).
export function onlyTimeMoved(before, after, key) {
  const a = before?.now?.[key];
  const b = after?.now?.[key];
  if (!a || !b) return false;
  const strip = (room, rec) =>
    JSON.stringify({ ...room, now: { ...room.now, [key]: { ...rec, at: 0, position: 0 } } });
  return strip(before, a) === strip(after, b) && b.at - a.at < NOW_SAVE_MS;
}

// What another device on the profile is watching, without the stream link.
export function nowPeek(room, { profile, device }, now) {
  const rec = castPrune(room, now).now[String(profile)];
  if (!rec || rec.device === device) return null;
  const p = rec.playback || {};
  const out = {
    name: rec.name || "another device",
    playing: !!rec.playing,
    position: livePosition(rec, now),
    duration: rec.duration || 0,
    title: p.name || "",
    type: p.type || "",
    id: p.id || "",
    videoId: p.videoId || ""
  };
  if (Number.isInteger(p.season)) out.season = p.season;
  if (Number.isInteger(p.episode)) out.episode = p.episode;
  if (p.poster) out.poster = p.poster;
  return out;
}

// Takes over what another device is playing: the link and the live
// position. The record moves to the taker, and the other device is told on
// its next report.
export function nowTake(room, { profile, device, name }, now) {
  const r = castPrune(room, now);
  const key = String(profile);
  const rec = r.now[key];
  if (!rec || rec.device === device) return { room: r, item: null };
  const startAt = livePosition(rec, now);
  r.handoffs[rec.device] = { at: now, to: name || "another device", session: rec.session || "" };
  r.now[key] = {
    ...rec,
    at: now,
    takenAt: now,
    device,
    session: "",
    name,
    position: startAt,
    playing: true
  };
  return { room: r, item: { startAt, playback: rec.playback } };
}

// Adds one item from the sender, keeping the newest 5 that haven't expired.
export function castSend(room, item, now) {
  const r = castPrune(room, now);
  const id = `${now}-${Math.random().toString(36).slice(2, 10)}`;
  r.items.push({
    id,
    at: now,
    from: item.device,
    profile: item.profile,
    startAt: item.startAt,
    playback: item.playback,
    taken: []
  });
  r.items = r.items.slice(-MAX_CAST_ITEMS);
  return r;
}

// A TV asks: notes it as seen (with its profile) and hands it the newest item
// for its profile that it didn't send and hasn't taken yet. Each TV takes an
// item once. Taking one also marks every older item for that profile as
// taken by this TV, so it never plays an older item after a newer one.
export function castPoll(room, { device, profile, name }, now) {
  const r = castPrune(room, now);
  r.tvs[device] = { at: now, name: str(name, 40), profile };
  const ids = Object.keys(r.tvs).sort((a, b) => (r.tvs[b]?.at || 0) - (r.tvs[a]?.at || 0));
  for (const id of ids.slice(MAX_TVS)) delete r.tvs[id];
  const takeBy = (it) => {
    const taken = Array.isArray(it.taken) ? it.taken : [];
    return taken.includes(device) ? it : { ...it, taken: [...taken, device].slice(-MAX_TVS) };
  };
  for (let i = r.items.length - 1; i >= 0; i -= 1) {
    const it = r.items[i];
    const taken = Array.isArray(it.taken) ? it.taken : [];
    if (it.profile !== profile || it.from === device || taken.includes(device)) continue;
    for (let j = 0; j <= i; j += 1) {
      if (r.items[j].profile === profile) r.items[j] = takeBy(r.items[j]);
    }
    return { room: r, item: r.items[i] };
  }
  return { room: r, item: null };
}

// Whether a TV on the account asked in the last 15 s. With a profile, only
// TVs on that profile count (a TV on another profile ignores the item).
export function tvSeenWithin(room, now, profile, ms = TV_SEEN_MS) {
  return Object.values(roomOf(room).tvs).some(
    (t) => now - (Number(t?.at) || 0) <= ms && (profile === undefined || t?.profile === profile)
  );
}

// The Durable Object holding one account's room. The worker checks the
// sign-in and the body before passing them on, so this trusts what it gets.
export class CastRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.room = null; // what's in memory
    this.saved = null; // what was last written
  }

  async load() {
    if (!this.room) {
      this.saved = roomOf(await this.state.storage.get("room"));
      this.room = this.saved;
    }
    return this.room;
  }

  // Memory changes only once the write went through, so a failed write
  // doesn't leave a "taken" mark the TV never got.
  async save(room) {
    await this.state.storage.put("room", room);
    this.room = room;
    this.saved = room;
  }

  // One alarm per room, set for when the oldest item expires (a new alarm
  // replaces the old one). None once the room has no items.
  async schedule(room) {
    const storage = this.state.storage;
    const ends = [
      ...room.items.map((it) => (Number(it.at) || 0) + CAST_TTL_MS),
      ...[...Object.values(room.now), ...Object.values(room.handoffs)].map(
        (rec) => (Number(rec.at) || 0) + NOW_STALE_MS
      )
    ];
    if (!ends.length) {
      if (storage.deleteAlarm) await storage.deleteAlarm();
      return;
    }
    if (storage.setAlarm) await storage.setAlarm(Math.min(...ends) + 1000);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "POST") return json({ error: "Not found." }, 404, "");
    const body = await request.json().catch(() => null);
    const now = Date.now();
    const room = await this.load();

    if (url.pathname === "/send" && isObject(body?.item)) {
      const next = castSend(room, body.item, now);
      await this.save(next);
      await this.schedule(next);
      return json({ ok: true, tv: tvSeenWithin(next, now, body.item.profile) }, 200, "");
    }

    if (url.pathname === "/poll" && isObject(body)) {
      const { room: next, item } = castPoll(room, body, now);
      // The TV asks every 3 s, so it hears of a takeover sooner here than
      // in its next 10 s report.
      const handoff = next.handoffs[body.device];
      if (handoff) delete next.handoffs[body.device];
      // The player checks the session, so a new player on the TV keeps going.
      // A TV asks every few seconds. Only write when items changed or the
      // stored "last seen" for this TV is getting old, to keep writes low.
      const before = this.saved.tvs[body.device];
      const changed =
        item ||
        handoff ||
        next.items.length !== this.saved.items.length ||
        !before ||
        before.profile !== body.profile ||
        now - (Number(before.at) || 0) > TV_SAVE_MS;
      if (changed) await this.save(next);
      else this.room = next;
      const peek = nowPeek(next, body, now);
      return json(
        {
          item: item ? { id: item.id, startAt: item.startAt, playback: item.playback } : null,
          ...(peek ? { now: peek } : {}),
          ...(handoff ? { handedTo: handoff.to, handedSession: handoff.session || "" } : {})
        },
        200,
        ""
      );
    }

    if (url.pathname === "/now" && isObject(body)) {
      const { room: next, handedTo } = nowReport(room, body, now);
      const pruned = castPrune(this.saved, now);
      // Reports set aside and stops that clear nothing change nothing, and a
      // routine "still playing" only reaches storage every 20 s or so; the
      // live record stays in memory either way.
      if (JSON.stringify(next) === JSON.stringify(castPrune(room, now))) {
        /* nothing new */
      } else if (onlyTimeMoved(pruned, next, String(body.profile))) {
        this.room = next;
      } else {
        await this.save(next);
        await this.schedule(next);
      }
      return json(handedTo ? { ok: true, handedTo } : { ok: true }, 200, "");
    }

    if (url.pathname === "/peek" && isObject(body)) {
      return json({ now: nowPeek(room, body, now) }, 200, "");
    }

    if (url.pathname === "/take" && isObject(body)) {
      const { room: next, item } = nowTake(room, body, now);
      if (item) {
        await this.save(next);
        await this.schedule(next);
      }
      return json({ item }, 200, "");
    }

    return json({ error: "Not found." }, 404, "");
  }

  // Clears expired items, so a stream link isn't kept after 120 s, then
  // sets the alarm for the next item to expire.
  async alarm() {
    const room = await this.load();
    const next = castPrune(room, Date.now());
    if (JSON.stringify(next) !== JSON.stringify(room)) await this.save(next);
    await this.schedule(next);
  }
}

const CAST_PATHS = ["/cast/send", "/cast/poll", "/cast/now", "/cast/peek", "/cast/take"];

async function handleCast(request, env, origin, path) {
  if (!env.CAST) return json({ error: "Play on TV isn't connected." }, 500, origin);

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (overBrake(ip, recentCast, CAST_PER_MINUTE))
    return json({ error: "Too many requests. Try again soon." }, 429, origin);

  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token || token.length > 4000) return json({ error: "Sign in first." }, 401, origin);

  // The body may hold a stream link with a key in it: never echo it.
  const text = await request.text();
  if (text.length > MAX_CAST_BODY) return json({ error: "Too much data." }, 413, origin);
  let body;
  try {
    body = JSON.parse(text);
  } catch (_) {
    return json({ error: "Send a JSON object." }, 400, origin);
  }
  const send = path === "/cast/send";
  const report = path === "/cast/now";
  const checked = send ? cleanCast(body) : report ? cleanNow(body) : cleanPoll(body);
  if (checked.error) return json({ error: checked.error }, 400, origin);

  let user;
  try {
    user = await userOf(token, env);
  } catch (_) {
    return json({ error: "Couldn't check the sign-in. Try again later." }, 502, origin);
  }
  if (!user) return json({ error: "Sign in again." }, 401, origin);

  try {
    const stub = env.CAST.get(env.CAST.idFromName(user));
    const res = await stub.fetch(`https://cast/${path.slice("/cast/".length)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(send ? { item: checked.item } : report ? checked.now : checked.poll)
    });
    if (!res.ok) throw new Error(`room ${res.status}`);
    return json(await res.json(), 200, origin);
  } catch (_) {
    return json({ error: "Couldn't reach Play on TV. Try again." }, 502, origin);
  }
}

// --- Requests -------------------------------------------------------------------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");

    const origin = allowedOrigin(request);
    if (!origin) return json({ error: "Not allowed." }, 403, "");
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    const isCast = CAST_PATHS.includes(url.pathname);
    if ((url.pathname !== "/sync" && !isCast) || request.method !== "POST")
      return json({ error: "Not found." }, 404, origin);
    if (isCast) return handleCast(request, env, origin, url.pathname);
    if (!env.STORE) return json({ error: "Sync storage isn't connected." }, 500, origin);

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (overBrake(ip)) return json({ error: "Too many requests. Try again soon." }, 429, origin);

    const auth = request.headers.get("Authorization") || "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!token || token.length > 4000) return json({ error: "Sign in first." }, 401, origin);

    const text = await request.text();
    if (text.length > MAX_BODY) return json({ error: "Too much data." }, 413, origin);
    let body;
    try {
      body = JSON.parse(text);
    } catch (_) {
      return json({ error: "Send a JSON object." }, 400, origin);
    }
    const checked = checkUpload(body);
    if (checked.error) return json({ error: checked.error }, 400, origin);

    let user;
    try {
      user = await userOf(token, env);
    } catch (_) {
      return json({ error: "Couldn't check the sign-in. Try again later." }, 502, origin);
    }
    if (!user) return json({ error: "Sign in again." }, 401, origin);

    const key = `sync:${user}:${checked.upload.profile}`;
    const raw = await env.STORE.get(key);
    let stored = null;
    try {
      stored = raw ? JSON.parse(raw) : null;
    } catch (_) {
      stored = null;
    }
    const next = mergeDoc(stored, checked.upload);
    const out = JSON.stringify(next);
    // Only write when something changed (KV has a daily write allowance).
    const before = stored ? JSON.stringify({ ...stored, devices: stripAt(stored.devices) }) : "";
    const after = JSON.stringify({ ...next, devices: stripAt(next.devices) });
    if (before !== after) await env.STORE.put(key, out);
    return json(next, 200, origin);
  }
};

function stripAt(devices) {
  const out = {};
  for (const [id, d] of Object.entries(isObject(devices) ? devices : {})) out[id] = d?.log || null;
  return out;
}
