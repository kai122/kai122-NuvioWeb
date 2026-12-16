// Which sources to show and try first, from what add-ons already say about
// each one: resolution, file size and seeders (tested in Node, see
// scripts/touch/sourceRank.test.mjs). Keep this file free of newer syntax:
// it runs in the TV's Chrome 100.

const UHD_RE = /\b(2160p|4k|uhd)\b/i;
const RES_RE = /\b(1080|720|576|480)[pi]\b/i;
const SD_RE = /\bsd\b/i;
const SIZE_RE = /(\d+(?:[.,]\d+)?)\s?(TB|TiB|GB|GiB|MB|MiB)\b/i;
const SEEDS_RE = /👤\s*(\d+)|\bseed(?:er)?s?\b\s*[:=]?\s*(\d+)/i;
const EPISODE_RE = /\bS\d{1,2}[ ._-]?E\d{1,3}\b|\b\d{1,2}x\d{2}\b/i;
const PACK_RE = /\b(complete|season|seasons|pack)\b|\bS\d{1,2}\b/i;
const CAM_RE = /\b(hd)?cam(rip)?\b|\btele(sync|cine)\b|\bhdts\b/i;

// Below this many seeders a torrent tends to stall: it goes after the rest.
const FEW_SEEDERS = 5;
// At this many seeders and up, a source gets full credit for its seeders.
const PLENTY_SEEDERS = 50;
// Smaller than this, a "file" is more likely a sample or a broken listing.
const MIN_BYTES = 100 * 1024 ** 2;

function text(stream) {
  const hints = (stream && stream.behaviorHints) || {};
  return [
    stream && stream.name,
    stream && stream.title,
    stream && stream.description,
    hints.filename
  ]
    .filter(Boolean)
    .join("\n");
}

// { res, bytes, seeders, cam } for one stream. res is 2160, 1080, 720, 480
// or 0 (not said); bytes is 0 when unknown (or a whole season pack);
// seeders is null when the add-on doesn't show them (often a debrid
// cache, which needs none).
export function streamInfo(stream) {
  const all = text(stream);
  let res = 0;
  if (UHD_RE.test(all)) res = 2160;
  else {
    const m = all.match(RES_RE);
    if (m) res = Number(m[1]) >= 1080 ? 1080 : Number(m[1]) >= 720 ? 720 : 480;
    else if (SD_RE.test(all)) res = 480;
  }
  let bytes = Number(stream && stream.behaviorHints && stream.behaviorHints.videoSize) || 0;
  if (!(bytes > 0)) {
    bytes = 0;
    const m = all.match(SIZE_RE);
    const pack = !EPISODE_RE.test(all) && PACK_RE.test(all);
    if (m && !pack) {
      const unit = m[2].toUpperCase().charAt(0);
      const scale = unit === "T" ? 1024 ** 4 : unit === "G" ? 1024 ** 3 : 1024 ** 2;
      bytes = Number(m[1].replace(",", ".")) * scale;
    }
  }
  const s = all.match(SEEDS_RE);
  const seeders = s ? Number(s[1] || s[2]) : null;
  return { res, bytes, seeders, cam: CAM_RE.test(all) };
}

// The resolution to aim for. setting: "auto" (1080p on the iPad, which
// can't show 4K; 4K on the TV), "2160", "1080", "720", or "addon" (0: keep
// the add-ons' own order).
export function targetResolution(setting, tv) {
  if (setting === "addon") return 0;
  const n = Number(setting);
  if (n === 2160 || n === 1080 || n === 720) return n;
  return tv ? 2160 : 1080;
}

// Resolution groups in the order to show them: the target, then lower ones
// (best first), then sources that don't say, then higher ones.
function tierOf(res, target) {
  if (res === target) return 0;
  if (res && res < target) return 1 + (target - res) / 10000;
  if (!res) return 2;
  return 3 + res / 10000;
}

// What a source "costs": its size, made bigger when few people seed it.
function cost(info) {
  if (!info.bytes || info.bytes < MIN_BYTES) return Infinity;
  if (info.seeders === null) return info.bytes;
  const credit = Math.min(1, Math.log(info.seeders + 1) / Math.log(PLENTY_SEEDERS + 1));
  return info.bytes / Math.max(credit, 0.05);
}

// Items ({ stream, ... }) in the order to show and try them. target 0
// returns the list as it is. preferSmall sorts each resolution by cost;
// otherwise each keeps the add-ons' order. Camera recordings and sources
// with almost no seeders go after the rest. Returns a new list.
export function rankSources(list, { target, preferSmall }) {
  if (!target) return list;
  return list
    .map((item, i) => {
      const info = streamInfo(item.stream);
      const weak = info.cam || (info.seeders !== null && info.seeders < FEW_SEEDERS);
      return { item, i, weak, tier: tierOf(info.res, target), cost: preferSmall ? cost(info) : 0 };
    })
    .sort((a, b) => {
      if (a.weak !== b.weak) return a.weak ? 1 : -1;
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.cost !== b.cost)
        return a.cost === Infinity ? 1 : b.cost === Infinity ? -1 : a.cost - b.cost;
      return a.i - b.i;
    })
    .map((x) => x.item);
}

// What the Streams screen says when no add-on sent a stream: groups are the
// answers, { addon, streams, error }. When every add-on failed to answer,
// it's most likely the connection, not the title.
export function emptyStreamsMessage(groups) {
  const failed = groups.length > 0 && groups.every((group) => group.error);
  return failed
    ? "Couldn't reach your stream add-ons. Check your connection and choose Refresh."
    : "No streams found for this title.";
}
