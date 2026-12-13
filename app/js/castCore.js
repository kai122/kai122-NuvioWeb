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
