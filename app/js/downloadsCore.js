// Small helpers for offline downloads, kept free of the DOM so the Node
// tests (scripts/touch) can check them.

// Smaller than this, a "video" is almost always a debrid status clip
// ("still downloading", "not cached"), not the episode or film.
export const MIN_VIDEO_BYTES = 25 * 1024 * 1024;

const SIZE_RE = /(\d+(?:[.,]\d+)?)\s?(TB|GB|MB)\b/i;
const UNITS = { MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };

// The file size an add-on lists for a stream, in bytes (0 when unknown).
export function expectedBytes(stream) {
  const hinted = Number(stream?.behaviorHints?.videoSize);
  if (hinted > 0) return hinted;
  const text = [stream?.title, stream?.description, stream?.name].filter(Boolean).join(" ");
  const match = text.match(SIZE_RE);
  if (!match) return 0;
  return Math.round(Number(match[1].replace(",", ".")) * UNITS[match[2].toUpperCase()]);
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(n >= 10 * 1024 ** 3 ? 0 : 1)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

// HLS playlists are many small files, not one: they can't be saved this way.
export function canDownloadUrl(url) {
  const text = String(url || "");
  return /^https?:\/\//i.test(text) && !/m3u8|\/hls\//i.test(text);
}

// The whole file's size from a response to a request that started at
// `offset` (206 with Content-Range, or 200 with Content-Length).
export function totalFromResponse(status, contentRange, contentLength, offset = 0) {
  const fromRange = /\/(\d+)\s*$/.exec(String(contentRange || ""));
  if (fromRange) return Number(fromRange[1]);
  const length = Number(contentLength);
  if (!(length > 0)) return 0;
  return status === 206 ? offset + length : length;
}

// Where a 206 answer actually starts ("bytes 1000-1999/5000" -> 1000).
export function rangeStart(contentRange) {
  const match = /bytes\s+(\d+)-/i.exec(String(contentRange || ""));
  return match ? Number(match[1]) : -1;
}

// "mkv" (Matroska/WebM, starts with the EBML magic number), "mp4" (has an
// ftyp box) or "" when the first bytes don't say.
export function containerOf(bytes) {
  const b = bytes || [];
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "mkv";
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return "mp4";
  return "";
}

// A file name the private storage accepts, unique per video.
export function downloadId(videoId, now = Date.now()) {
  const base = String(videoId || "video")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || "video"}-${now.toString(36)}`;
}

// The downloaded episode that comes right after `entry` in the same show.
export function nextDownloaded(list, entry) {
  if (!entry?.metaId || entry.season == null) return null;
  const key = (e) => Number(e.season) * 100000 + Number(e.episode);
  const here = key(entry);
  return (
    list
      .filter(
        (e) =>
          e.status === "done" &&
          e.metaId === entry.metaId &&
          e.season != null &&
          Number(e.season) > 0 &&
          key(e) > here
      )
      .sort((a, b) => key(a) - key(b))[0] || null
  );
}

// Episodes after `current` in a show's list, for "this and the next N".
// count: how many more; "season" for the rest of the same season.
export function followingEpisodes(episodes, currentId, count, isReleased = () => true) {
  const i = episodes.findIndex((v) => v.id === currentId);
  if (i < 0) return [];
  const here = episodes[i];
  const after = episodes.slice(i + 1).filter((v) => v.season > 0 && isReleased(v));
  if (count === "season") return after.filter((v) => v.season === here.season);
  return after.slice(0, Math.max(0, Number(count) || 0));
}

// Sort for the Downloads page: shows grouped, episodes in order, newest
// titles first.
export function sortDownloads(list) {
  const groupAdded = new Map();
  for (const e of list) {
    const key = e.metaId || e.id;
    groupAdded.set(key, Math.max(groupAdded.get(key) || 0, e.addedAt || 0));
  }
  return [...list].sort((a, b) => {
    const ga = groupAdded.get(a.metaId || a.id);
    const gb = groupAdded.get(b.metaId || b.id);
    if ((a.metaId || a.id) !== (b.metaId || b.id)) return gb - ga;
    return (
      Number(a.season ?? 0) - Number(b.season ?? 0) ||
      Number(a.episode ?? 0) - Number(b.episode ?? 0)
    );
  });
}

// The Downloads tab's cards: one group per show or film, in the order of
// sortDownloads (newest first), episodes in order inside each group.
export function groupDownloads(list) {
  const groups = [];
  const byKey = new Map();
  for (const entry of sortDownloads(list)) {
    const key = String(entry.metaId || entry.id);
    let group = byKey.get(key);
    if (!group) {
      group = { key, name: entry.name || "Video", isShow: false, items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    if (entry.season != null && entry.season !== "") group.isShow = true;
    group.items.push(entry);
  }
  return groups;
}

// How far a group's unfinished downloads have got, for its card.
// ratio covers only what isn't finished yet (0 to 1).
export function groupProgress(items) {
  const pending = items.filter((e) => e.status !== "done");
  const count = (status) => pending.filter((e) => e.status === status).length;
  let got = 0;
  let total = 0;
  let unknown = 0;
  for (const e of pending) {
    const size = e.total || e.expected || 0;
    if (size) {
      got += Math.min(size, e.received || 0);
      total += size;
    } else unknown += 1;
  }
  // Items of unknown size count as an average-sized one with nothing saved.
  if (unknown && total) total += (total / (pending.length - unknown)) * unknown;
  return {
    pending: pending.length,
    downloading: count("downloading"),
    queued: count("queued"),
    paused: count("paused"),
    failed: count("failed"),
    ratio: total ? Math.min(1, got / total) : 0
  };
}

// Whether this browser can keep videos in the app's own storage. Checked on the
// page, where browsers (Safari included) don't show the worker-only file
// writer, so only what the page can see is checked here.
export function offlineSaveProblem(scope) {
  if (typeof scope.Worker !== "function") return "this browser can't run background downloads";
  if (typeof scope.navigator?.storage?.getDirectory !== "function")
    return "this browser has no private file storage for apps";
  return "";
}

export function canSaveOffline(scope) {
  return !offlineSaveProblem(scope);
}

// --- Skip Intro times saved with a download ---------------------------------
// Looked up online when the download starts, kept in the list, so Skip
// Intro / Recap / Credits work with no internet. JSON has no Infinity, so
// "to the end of the video" is kept as null.
export function encodeSkip(list) {
  return (Array.isArray(list) ? list : [])
    .filter((s) => s && typeof s.kind === "string" && s.kind && Number.isFinite(s.start))
    .map((s) => ({ kind: s.kind, start: s.start, end: Number.isFinite(s.end) ? s.end : null }));
}

export function decodeSkip(saved) {
  return (Array.isArray(saved) ? saved : [])
    .filter((s) => s && typeof s.kind === "string" && s.kind && typeof s.start === "number")
    .map((s) => ({ kind: s.kind, start: s.start, end: s.end == null ? Infinity : Number(s.end) }))
    .filter(
      (s) =>
        Number.isFinite(s.start) &&
        s.start >= 0 &&
        (s.end === Infinity || Number.isFinite(s.end)) &&
        s.end > s.start
    )
    .sort((a, b) => a.start - b.start);
}

// Whether to look a download's skip times up (again): never looked, or
// nothing found last time (no data yet, or no internet then) a while ago.
export function needsSkipLookup(entry, now = Date.now(), retryMs = 6 * 60 * 60 * 1000) {
  if (!entry || entry.status === "failed") return false;
  if (!Array.isArray(entry.skip)) return true;
  return !entry.skip.length && !(now - (entry.skipAt || 0) < retryMs);
}

// The episode's number counting from the show's first episode (specials
// left out), as the anime skip lookup wants it. 0 when not found.
export function absoluteEpisodeOf(videos, videoId) {
  const episodes = (Array.isArray(videos) ? videos : [])
    .filter((v) => v && v.id && Number(v.season) > 0)
    .map((v) => ({ id: v.id, season: Number(v.season), episode: Number(v.episode ?? v.number) }))
    .sort((a, b) => a.season - b.season || a.episode - b.episode);
  const i = episodes.findIndex((v) => v.id === videoId);
  return i >= 0 ? i + 1 : 0;
}
