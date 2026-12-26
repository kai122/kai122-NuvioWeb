// Live TV, the parts with no screen: reading playlists (M3U) and TV guides
// (XMLTV), the sports collections, quality labels and what's on now.
// Used by screens/live.js and by the deploy's channel check
// (scripts/touch/live-check.mjs), and tested in scripts/touch/live.test.mjs.

export const COLLECTIONS = [
  { id: "football", label: "Football" },
  { id: "motorsport", label: "Motorsport" },
  { id: "cricket", label: "Cricket" },
  { id: "rugby", label: "Rugby" },
  { id: "basketball", label: "Basketball" },
  { id: "tennis", label: "Tennis" },
  { id: "combat", label: "Combat sports" },
  { id: "general", label: "More sports" }
];

// Channels grouped into the collections above, in that order. A channel can
// sit in more than one (Red Bull TV is motorsport and more). Empty ones are
// left out.
export function groupByCollection(channels) {
  return COLLECTIONS.map((c) => ({
    ...c,
    channels: channels.filter((ch) => (ch.collections || []).includes(c.id))
  })).filter((c) => c.channels.length);
}

// --- M3U playlists ---------------------------------------------------------------

function attrs(line) {
  const out = {};
  for (const m of line.matchAll(/([a-zA-Z0-9-]+)="([^"]*)"/g)) out[m[1].toLowerCase()] = m[2];
  return out;
}

// Each channel of an M3U playlist: name, link, logo, group and guide id.
// Lines that aren't links (#EXTVLCOPT and the like) are skipped.
export function parseM3u(text, { limit = 5000 } = {}) {
  const lines = String(text || "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/);
  const channels = [];
  let info = null;
  let guide = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTM3U")) {
      const a = attrs(line);
      guide = a["x-tvg-url"] || a["url-tvg"] || "";
      continue;
    }
    if (line.startsWith("#EXTINF")) {
      const a = attrs(line);
      const comma = line.lastIndexOf(",");
      info = {
        name: (comma >= 0 ? line.slice(comma + 1) : "").trim() || a["tvg-name"] || "Channel",
        logo: a["tvg-logo"] || "",
        group: a["group-title"] || "",
        tvgId: a["tvg-id"] || ""
      };
      continue;
    }
    if (line.startsWith("#")) continue;
    if (!/^https?:\/\//i.test(line)) {
      info = null;
      continue;
    }
    channels.push({ ...(info || { name: line, logo: "", group: "", tvgId: "" }), url: line });
    info = null;
    if (channels.length >= limit) break;
  }
  return { channels, guide: guide.split(",")[0].trim() };
}

// Channels of a playlist by group, in the playlist's order.
export function groupByTitle(channels) {
  const groups = new Map();
  for (const ch of channels) {
    const key = ch.group || "Channels";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ch);
  }
  return [...groups].map(([label, list]) => ({ label, channels: list }));
}

// --- XMLTV guides ---------------------------------------------------------------

// "20261226210000 +0000" to a time in ms. Without a zone it's taken as UTC.
export function xmltvTime(value) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{2})?(\d{2})?/.exec(
    String(value || "").trim()
  );
  if (!m) return NaN;
  const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  if (!m[7]) return utc;
  const sign = m[7].startsWith("-") ? -1 : 1;
  const offset = sign * (Math.abs(+m[7]) * 60 + +(m[8] || 0));
  return utc - offset * 60000;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function decodeXml(text) {
  return String(text || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] === "#")
      return String.fromCodePoint(
        e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      );
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

// The guide's channels (id to names, id to logo) and programmes (id to a list sorted by
// start). Only programmes ending after `from` and starting before `to` are
// kept, and only for the wanted ids when a set is given.
export function parseXmltv(text, { wanted = null, from = -Infinity, to = Infinity } = {}) {
  const src = String(text || "");
  const names = {};
  const icons = {};
  for (const m of src.matchAll(/<channel\s+id="([^"]*)"[^>]*>([\s\S]*?)<\/channel>/g)) {
    const id = decodeXml(m[1]);
    const icon = /<icon\s+src="([^"]+)"/.exec(m[2]);
    if (icon && /^https:\/\//.test(decodeXml(icon[1]))) icons[id] = decodeXml(icon[1]);
    names[id] = [...m[2].matchAll(/<display-name[^>]*>([\s\S]*?)<\/display-name>/g)].map((d) =>
      decodeXml(d[1]).trim()
    );
  }
  const programmes = {};
  for (const m of src.matchAll(/<programme\s([^>]*)>([\s\S]*?)<\/programme>/g)) {
    const a = attrs(m[1]);
    const id = decodeXml(a.channel || "");
    if (wanted && !wanted.has(id)) continue;
    const start = xmltvTime(a.start);
    const stop = xmltvTime(a.stop);
    if (!Number.isFinite(start) || !Number.isFinite(stop) || stop <= from || start >= to) continue;
    const title = /<title[^>]*>([\s\S]*?)<\/title>/.exec(m[2]);
    const desc = /<desc[^>]*>([\s\S]*?)<\/desc>/.exec(m[2]);
    (programmes[id] ||= []).push({
      start,
      stop,
      title: decodeXml(title?.[1] || "").trim(),
      desc: decodeXml(desc?.[1] || "")
        .trim()
        .slice(0, 300)
    });
  }
  for (const list of Object.values(programmes)) list.sort((a, b) => a.start - b.start);
  return { names, icons, programmes };
}

// What's on now and next from a sorted list of programmes.
export function nowNext(list, now = Date.now()) {
  const items = list || [];
  const i = items.findIndex((p) => p.start <= now && now < p.stop);
  if (i >= 0) return { now: items[i], next: items[i + 1] || null };
  return { now: null, next: items.find((p) => p.start > now) || null };
}

// A name boiled down for matching a channel to a guide ("FIFA+ (720p)",
// "FIFA Plus" and "fifa+" all match).
export function nameKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/\+/g, "plus")
    .replace(/&/g, "and")
    .replace(/\b(hd|fhd|uhd|4k|tv|channel|network|the)\b/g, " ")
    .replace(/[^a-z0-9]+/g, "");
}

// --- Stream quality ---------------------------------------------------------------

// The best picture an HLS master playlist offers: { height, fps, variants }.
// A media playlist (no variants) gives { height: 0, variants: 0 }.
export function masterInfo(text) {
  let height = 0;
  let fps = 0;
  let variants = 0;
  for (const line of String(text || "").split(/\r?\n/)) {
    if (!line.startsWith("#EXT-X-STREAM-INF")) continue;
    variants += 1;
    const res = /RESOLUTION=(\d+)x(\d+)/i.exec(line);
    const rate = /FRAME-RATE=([\d.]+)/i.exec(line);
    const hgt = res ? +res[2] : 0;
    const f = rate ? Math.round(+rate[1]) : 0;
    if (hgt > height || (hgt === height && f > fps)) {
      height = hgt;
      fps = f;
    }
  }
  return { height, fps, variants };
}

// "1080p", "720p · 50 fps", "4K"; "" when unknown. 25 and 30 fps are the
// usual and aren't named.
export function qualityLabel({ height = 0, fps = 0 } = {}) {
  if (!height) return "";
  const size = height >= 2000 ? "4K" : height >= 1000 ? "1080p" : height >= 700 ? "720p" : "SD";
  return fps >= 48 ? `${size} · ${fps} fps` : size;
}

// The first link of a channel that hasn't failed on this device; the failed
// ones come last as a last resort.
export function orderUrls(urls, failed = new Set()) {
  const list = (urls || []).filter(Boolean);
  return [...list.filter((u) => !failed.has(u)), ...list.filter((u) => failed.has(u))];
}

// A link's host, for the sources sheet ("rbmn-live.akamaized.net").
export function hostOf(url) {
  try {
    return new URL(url).host;
  } catch (_) {
    return "";
  }
}
