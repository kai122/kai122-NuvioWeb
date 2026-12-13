// Sync helper for the Nuvio touch app (Cloudflare Worker).
//
// The Nuvio account already keeps the Library, Continue Watching and watched
// history in step between devices. This worker keeps the few things it
// doesn't, for the same account:
// - the watch time for the Stats page (one log per device, added up in the app),
// - Continue Watching cards removed by hand,
// - shows taken out of the Library by hand (so auto-add leaves them out),
// - when each show's new episodes were last seen (for the "New" badges).
//
// - POST /sync  { profile, device, log, cwHidden, skip, seen }
//   with "Authorization: Bearer <Nuvio access token>"
//   -> { devices: { id: { log, at } }, cwHidden, skip, seen }
//   merges what the device sends into what's stored and returns the result.
// - GET /health -> "ok"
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
const PER_MINUTE = 20;
const TOKEN_CACHE_MS = 10 * 60 * 1000;

const recent = new Map(); // ip -> { minute, count }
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

function overBrake(ip) {
  const minute = Math.floor(Date.now() / 60000);
  const seen = recent.get(ip);
  if (!seen || seen.minute !== minute) {
    if (recent.size > 1000) recent.clear();
    recent.set(ip, { minute, count: 1 });
    return false;
  }
  seen.count += 1;
  return seen.count > PER_MINUTE;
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
      seen: cleanTimes(body.seen, MAX_SEEN)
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

// --- Requests -------------------------------------------------------------------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");

    const origin = allowedOrigin(request);
    if (!origin) return json({ error: "Not allowed." }, 403, "");
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    if (url.pathname !== "/sync" || request.method !== "POST")
      return json({ error: "Not found." }, 404, origin);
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
