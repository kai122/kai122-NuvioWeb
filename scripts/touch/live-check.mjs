// The deploy's check of the free sports channels (app/live/channels.json).
// For each link: the playlist loads, its best picture, and one video segment
// downloads. Then a TV guide for the next two days, from public XMLTV guides.
// Writes <out>/status.json and <out>/guide.json, read by the Live tab.
//
//   node scripts/touch/live-check.mjs dist/app/live
//
// The check runs on a GitHub runner (in the US), so "works" means it works
// from there; the app checks again on the device itself.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createGunzip } from "node:zlib";
import { Readable } from "node:stream";
import { masterInfo, nameKey, parseXmltv } from "../../app/js/liveCore.js";

// Stricter than nameKey for the guide: "Tennis Channel" mustn't match
// "Tennis TV". Only case, spaces and punctuation are ignored.
const guideKey = (name) =>
  String(name || "")
    .toLowerCase()
    .replace(/\+/g, "plus")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "");

const out = process.argv[2] || "dist/app/live";
const CHANNELS = JSON.parse(
  readFileSync(new URL("../../app/live/channels.json", import.meta.url), "utf8")
).channels;
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
// Public XMLTV guides (programme listings only), tried in this order.
const GUIDES = ["UK1", "US1", "US_SPORTS1", "PLEX1", "RAKUTEN_EN1", "AU1", "DISTROTV1"].map(
  (n) => `https://epgshare01.online/epgshare01/epg_ripper_${n}.xml.gz`
);
const HOURS_AHEAD = 48;

async function get(url, { timeout = 15000, range = false } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, ...(range ? { range: "bytes=0-65535" } : {}) },
      redirect: "follow",
      signal: controller.signal
    });
    const body = range ? new Uint8Array(await res.arrayBuffer()) : await res.text();
    return { status: res.status, url: res.url, body };
  } finally {
    clearTimeout(timer);
  }
}

function firstUri(text, base) {
  for (const line of String(text).split(/\r?\n/)) {
    const l = line.trim();
    if (l && !l.startsWith("#")) return new URL(l, base).href;
  }
  return "";
}

function bestVariant(text, base) {
  let best = null;
  const lines = String(text).split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!line.startsWith("#EXT-X-STREAM-INF")) return;
    const bw = +(/BANDWIDTH=(\d+)/.exec(line)?.[1] || 0);
    const uri = lines.slice(i + 1).find((l) => l.trim() && !l.startsWith("#"));
    if (uri && (!best || bw > best.bw)) best = { bw, uri: new URL(uri.trim(), base).href };
  });
  return best?.uri || "";
}

async function checkUrl(url) {
  const started = Date.now();
  try {
    const master = await get(url);
    if (master.status >= 400) return { ok: false, error: `HTTP ${master.status}` };
    if (!String(master.body).includes("#EXTM3U")) return { ok: false, error: "Not a playlist" };
    const info = masterInfo(master.body);
    let media = { body: master.body, url: master.url };
    if (info.variants) {
      const variant = bestVariant(master.body, master.url);
      media = await get(variant);
      if (media.status >= 400) return { ok: false, ...info, error: `Variant HTTP ${media.status}` };
    }
    const segment = firstUri(media.body, media.url);
    if (!segment) return { ok: false, ...info, error: "No segments" };
    const seg = await get(segment, { range: true });
    if (seg.status >= 400) return { ok: false, ...info, error: `Segment HTTP ${seg.status}` };
    if (!seg.body.length) return { ok: false, ...info, error: "Empty segment" };
    return { ok: true, height: info.height, fps: info.fps, ms: Date.now() - started };
  } catch (error) {
    return { ok: false, error: error.name === "AbortError" ? "Timed out" : String(error.message) };
  }
}

async function checkAll() {
  const channels = {};
  for (const ch of CHANNELS) {
    const links = [];
    for (const url of ch.urls) links.push({ url, ...(await checkUrl(url)) });
    const working = links.filter((l) => l.ok);
    channels[ch.id] = {
      ok: working.length > 0,
      height: Math.max(0, ...working.map((l) => l.height || 0)),
      fps: Math.max(0, ...working.map((l) => l.fps || 0)),
      links
    };
    const mark = working.length ? "ok  " : "FAIL";
    console.log(`${mark} ${ch.name}: ${links.map((l) => (l.ok ? "ok" : l.error)).join(", ")}`);
  }
  return channels;
}

// Reads a gzipped XMLTV guide piece by piece and keeps what's needed.
async function readGuide(url, from, to) {
  const res = await fetch(url, {
    headers: { "user-agent": UA },
    signal: AbortSignal.timeout(240000)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = Readable.fromWeb(res.body).pipe(createGunzip());
  text.setEncoding("utf8");
  const names = {};
  const icons = {};
  const programmes = {};
  let buffer = "";
  const take = (chunk, final) => {
    buffer += chunk;
    const end = final
      ? buffer.length
      : Math.max(buffer.lastIndexOf("</programme>"), buffer.lastIndexOf("</channel>"));
    if (end < 0) return;
    const cut = final ? end : buffer.indexOf(">", end) + 1;
    const part = parseXmltv(buffer.slice(0, cut), { from, to });
    Object.assign(names, part.names);
    Object.assign(icons, part.icons);
    for (const [id, list] of Object.entries(part.programmes)) (programmes[id] ||= []).push(...list);
    buffer = buffer.slice(cut);
  };
  for await (const chunk of text) take(chunk, false);
  take("", true);
  for (const list of Object.values(programmes)) list.sort((a, b) => a.start - b.start);
  return { names, icons, programmes };
}

async function buildGuide() {
  const from = Date.now() - 3 * 3600 * 1000;
  const to = Date.now() + HOURS_AHEAD * 3600 * 1000;
  const wanted = new Map(
    CHANNELS.map((ch) => [ch.id, new Set([ch.name, ...(ch.guideNames || [])].map(guideKey))])
  );
  const guide = {};
  const logos = {};
  const matched = {};
  for (const url of GUIDES) {
    let data;
    try {
      data = await readGuide(url, from, to);
    } catch (error) {
      console.log(`guide ${url}: ${error.message}`);
      continue;
    }
    console.log(`guide ${url}: ${Object.keys(data.names).length} channels`);
    for (const [cid, keys] of wanted) {
      if (guide[cid]) continue;
      const hit = Object.entries(data.names).find(
        ([id, names]) => data.programmes[id]?.length && names.some((n) => keys.has(guideKey(n)))
      );
      if (!hit) continue;
      matched[cid] = `${hit[0]} (${url.split("_ripper_")[1]})`;
      if (data.icons[hit[0]]) logos[cid] = data.icons[hit[0]];
      guide[cid] = data.programmes[hit[0]]
        .slice(0, 60)
        .map((p) => ({ start: p.start, stop: p.stop, title: p.title, desc: p.desc }));
    }
    for (const ch of CHANNELS) {
      if (guide[ch.id]) continue;
      const word = nameKey(ch.name).slice(0, 6);
      const near = Object.entries(data.names)
        .filter(([, names]) => names.some((n) => nameKey(n).includes(word)))
        .slice(0, 4)
        .map(([id, names]) => `${id}=${names[0]}`);
      if (near.length) console.log(`  near ${ch.name}: ${near.join(" | ")}`);
    }
  }
  for (const ch of CHANNELS) console.log(`guide ${ch.name}: ${matched[ch.id] || "none"}`);
  return { guide, logos };
}

mkdirSync(out, { recursive: true });
const checkedAt = new Date().toISOString();
const channels = await checkAll();
writeFileSync(
  join(out, "status.json"),
  JSON.stringify({ checkedAt, from: "GitHub's servers in the US", channels })
);
let guide = {};
let logos = {};
try {
  ({ guide, logos } = await buildGuide());
} catch (error) {
  console.log(`guide failed: ${error.message}`);
}
writeFileSync(
  join(out, "guide.json"),
  JSON.stringify({ builtAt: checkedAt, channels: guide, logos })
);
const working = Object.values(channels).filter((c) => c.ok).length;
console.log(
  `${working} of ${CHANNELS.length} channels work; guide for ${Object.keys(guide).length}`
);
