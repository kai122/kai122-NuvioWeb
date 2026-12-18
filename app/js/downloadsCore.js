// Small helpers for offline downloads, kept free of the DOM so the Node
// tests (scripts/touch) can check them.
import { parseMkvHeader } from "./mkvprobe.js";
import { streamInfo } from "./sourceRank.js";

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
          !e.unplayable &&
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

// --- Video formats ------------------------------------------------------------------
// A downloaded file has to play with no internet, so a format this device
// can't decode (AV1 on most iPads) must never be saved.

const CODEC_NAMES = { av1: "AV1", hevc: "HEVC (H.265)", vp9: "VP9", avc: "H.264" };
export const codecName = (codec) => CODEC_NAMES[codec] || String(codec || "").toUpperCase();

// What a source's own listing says its video is: "av1", "hevc", "vp9" or ""
// (not said, which is usually H.264).
const HINTS = [
  ["av1", /\bAV1\b/i],
  ["vp9", /\bVP9\b/i],
  ["hevc", /\b(HEVC|[xh]\.?265)\b/i]
];
export function codecHint(stream) {
  const hints = stream?.behaviorHints || {};
  const text = [stream?.name, stream?.title, stream?.description, hints.filename]
    .filter(Boolean)
    .join(" ");
  const found = HINTS.find(([, re]) => re.test(text));
  return found ? found[0] : "";
}

// The newer video formats this device can't play, of av1, hevc and vp9.
// Checked the same way the player checks a file (Media Source, which plays
// MKVs; the video element when there's no Media Source). [] when it can't
// tell (no browser here).
// A device counts as able to play a format if it says yes to any of these.
const PROBES = {
  av1: ['video/mp4; codecs="av01.0.08M.08"', 'video/mp4; codecs="av01.0.05M.08"'],
  hevc: [
    'video/mp4; codecs="hvc1.1.6.L120.90"',
    'video/mp4; codecs="hvc1.1.6.L93.B0"',
    'video/mp4; codecs="hev1.1.6.L120.90"'
  ],
  vp9: ['video/mp4; codecs="vp09.00.10.08"', 'video/webm; codecs="vp9"']
};
export function unplayableCodecs(g = globalThis) {
  const MS = g.ManagedMediaSource || g.MediaSource;
  let video = null;
  try {
    video = g.document?.createElement?.("video") || null;
  } catch (_) {
    video = null;
  }
  if (!MS?.isTypeSupported && !video?.canPlayType) return [];
  const says = (type) => {
    try {
      return MS?.isTypeSupported ? MS.isTypeSupported(type) : !!video.canPlayType(type);
    } catch (_) {
      return true; // can't tell: don't block
    }
  };
  return Object.keys(PROBES).filter((codec) => !PROBES[codec].some(says));
}
let deviceBlocked = null;
export function deviceUnplayableCodecs() {
  if (!deviceBlocked) deviceBlocked = unplayableCodecs(globalThis);
  return deviceBlocked;
}

// The video format inside a file, from its first bytes (or, for an MP4 whose
// index is at the end, its last ones): "av1", "hevc", "avc", "vp9", "other",
// or "" when these bytes don't say.
const MKV_CODECS = {
  V_AV1: "av1",
  "V_MPEGH/ISO/HEVC": "hevc",
  "V_MPEG4/ISO/AVC": "avc",
  V_VP9: "vp9"
};
const MP4_CODECS = {
  av01: "av1",
  hvc1: "hevc",
  hev1: "hevc",
  dvh1: "hevc",
  dvhe: "hevc",
  avc1: "avc",
  avc3: "avc",
  dva1: "avc",
  dvav: "avc",
  vp09: "vp9"
};
export function videoCodecOf(bytes) {
  if (!bytes || bytes.length < 16) return "";
  if (containerOf(bytes) === "mkv") {
    const head = parseMkvHeader(bytes);
    const video = head?.tracks?.find((t) => t.type === "video");
    return video ? MKV_CODECS[video.codec] || "other" : "";
  }
  // MP4, or a piece of one: the sample entry in each track's "stsd" box
  // (size, "stsd", version and flags, entry count, then the entry's size
  // and its four-letter format).
  for (let i = 0; i + 20 <= bytes.length; i += 1) {
    if (
      bytes[i] !== 0x73 ||
      bytes[i + 1] !== 0x74 ||
      bytes[i + 2] !== 0x73 ||
      bytes[i + 3] !== 0x64
    )
      continue;
    const format = String.fromCharCode(bytes[i + 16], bytes[i + 17], bytes[i + 18], bytes[i + 19]);
    if (MP4_CODECS[format]) return MP4_CODECS[format];
  }
  return "";
}

// --- Which source to download -------------------------------------------------------
// The smallest file at 1080p, then 720p, then sources that don't say, then
// lower, then 4K. Camera recordings and torrents with almost no seeders go
// last. Among same-sized files the episode's own release group comes first.
// Items are { stream, ... }; returns a new list.
const SAMPLE_BYTES = 100 * 1024 ** 2;
function downloadTier(res) {
  if (res === 1080) return 0;
  if (res === 720) return 1;
  if (!res) return 2;
  if (res < 720) return 3;
  return 4;
}
export function rankForDownload(items, { bingeGroup = "" } = {}) {
  return items
    .map((item, i) => {
      const info = streamInfo(item.stream);
      return {
        item,
        i,
        weak: info.cam || (info.seeders !== null && info.seeders < 5),
        tier: downloadTier(info.res),
        bytes: info.bytes >= SAMPLE_BYTES ? info.bytes : Infinity,
        other: bingeGroup && item.stream?.behaviorHints?.bingeGroup === bingeGroup ? 0 : 1
      };
    })
    .sort(
      (a, b) =>
        Number(a.weak) - Number(b.weak) ||
        a.tier - b.tier ||
        (a.bytes === b.bytes
          ? 0
          : a.bytes === Infinity
            ? 1
            : b.bytes === Infinity
              ? -1
              : a.bytes - b.bytes) ||
        a.other - b.other ||
        a.i - b.i
    )
    .map((x) => x.item);
}

// Sources a download may use: not one already tried and turned down for
// this episode, and not in a format this device can't play.
export function downloadCandidates(items, { blocked = [], avoid = [], avoidGroups = [] } = {}) {
  return items.filter(({ stream }) => {
    if (avoid.includes(stream?.url)) return false;
    const group = stream?.behaviorHints?.bingeGroup;
    if (group && avoidGroups.includes(group)) return false;
    return !blocked.includes(codecHint(stream));
  });
}
