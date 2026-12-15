// Pure helpers for Play on TV (tested in Node, see scripts/touch/cast.test.mjs).
// Keep this file free of newer syntax: it runs in the TV's Chrome 100.

// The "nuvio-sync" worker (relay/sync-worker.js): companion sync and Play on TV.
export const SYNC_BASE = "https://nuvio-sync.nuvio-ff2c9472.workers.dev";

// The number the sync worker knows a Nuvio account profile by ("nuvio-2" is
// 2). Profiles kept only on this device are 0 and take no part. The prefix is
// CLOUD_PREFIX in services/nuvioAccount.js (not imported: that file needs a
// browser).
export function profileIndex(profileId) {
  const m = /^nuvio-(\d+)$/.exec(String(profileId || ""));
  return m ? Number(m[1]) : 0;
}

const isWebLink = (url) => typeof url === "string" && /^https?:\/\//i.test(url);

// Downloaded videos stay on this device, and only web links reach the TV.
export function canCast(playback) {
  return !!playback && !playback.offlineId && isWebLink(playback.url);
}

const wholeNumber = (v) => {
  if (v == null || v === "") return undefined;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
};

// What "Play on TV" sends: only the fields the worker keeps (cleanCast in
// relay/sync-worker.js), none left undefined. The worker calls the show's id
// "id"; the app calls it metaId.
export function castPayload(playback, options) {
  const p = playback || {};
  const hints = (p.stream && p.stream.behaviorHints) || {};
  const at = Number((options && options.startAt) || 0);
  const fields = [
    ["url", p.url],
    ["name", p.name],
    ["type", p.type],
    ["id", p.metaId || p.id],
    ["videoId", p.videoId],
    ["season", wholeNumber(p.season)],
    ["episode", wholeNumber(p.episode)],
    ["poster", /^https:\/\//i.test(String(p.poster || "")) ? p.poster : undefined],
    ["streamTitle", p.streamTitle],
    ["addonName", p.addonName],
    ["bingeGroup", p.bingeGroup],
    ["filename", hints.filename || p.filename]
  ];
  const out = {};
  for (const [k, v] of fields) {
    if (v != null && v !== "" && typeof v !== "object") out[k] = v;
  }
  return { startAt: Number.isFinite(at) && at > 0 ? at : 0, playback: out };
}

// What the TV's player gets from a polled item: the item's stream, where to
// start, and the show's id under the app's own name.
export function castPlayback(item) {
  const p = item && item.playback;
  if (!p || !isWebLink(p.url)) return null;
  const out = Object.assign({}, p, {
    startAt: Number(item.startAt) > 0 ? Number(item.startAt) : 0
  });
  if (p.id) out.metaId = p.id;
  return out;
}

// --- Continue here ------------------------------------------------------------------

// What this device calls itself to the others. iPadOS Safari says
// "Macintosh", so a Mac with touch is an iPad.
export function deviceLabel(ua, tv, touchPoints) {
  const agent = String(ua || "");
  if (tv) return "TV";
  if (/iPhone/.test(agent)) return "iPhone";
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && touchPoints > 1)) return "iPad";
  if (/Android/.test(agent) && /Mobile/.test(agent)) return "phone";
  if (/Android/.test(agent)) return "tablet";
  return "computer";
}

const PLAYING_EVERY_MS = 10000;
const PAUSED_EVERY_MS = 30000;

// Whether the player should report where it is: at once when play or pause
// changes, else every 10 s playing and 30 s paused (which keeps a paused
// player showing on the other devices).
export function reportDue(last, state, nowMs) {
  if (!last) return true;
  if (!!last.playing !== !!state.playing) return true;
  return nowMs - last.at >= (state.playing ? PLAYING_EVERY_MS : PAUSED_EVERY_MS);
}

function clock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

// The banner's two lines for what another device is playing.
export function handoffLines(now) {
  const where = `your ${now.name || "other device"}`;
  const head = `${now.playing ? "Watching" : "Paused"} on ${where}`;
  const parts = [now.title || "Something"];
  if (now.season != null && now.episode != null) parts.push(`S${now.season} E${now.episode}`);
  parts.push(clock(now.position));
  return { head, detail: parts.join(" · ") };
}

// Where to start when taking over: 3 s back, so no line of dialogue is lost
// in the moment it takes to switch.
export function resumeFrom(position) {
  return Math.max(0, Math.round((Number(position) - 3) * 10) / 10);
}
