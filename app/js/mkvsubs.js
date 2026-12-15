// Takes the text subtitles that are built into an MKV file (SRT, ASS/SSA and
// WebVTT tracks) out of it, so they can be shown with a downloaded video when
// there's no internet. Safari can't show them itself, and the MKV repackager
// only carries the video and the sound across.
//
// It reads the file from start to end in large pieces (on this device, so it
// takes seconds, not minutes) and keeps only the subtitle blocks. Picture
// subtitles (Blu-ray PGS, DVD VobSub) can't be turned into text and are left
// out. Kept free of the DOM so the Node tests can run it on real files.

const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  Info: 0x1549a966,
  TimecodeScale: 0x2ad7b1,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  Language: 0x22b59c,
  LanguageBCP47: 0x22b59d,
  Name: 0x536e,
  FlagForced: 0x55aa,
  FlagDefault: 0x88,
  ContentEncodings: 0x6d80,
  ContentEncoding: 0x6240,
  ContentCompression: 0x5034,
  ContentCompAlgo: 0x4254,
  ContentCompSettings: 0x4255,
  Cluster: 0x1f43b675,
  Timecode: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  BlockDuration: 0x9b
};
// Elements that sit directly in the Segment: one of these ends a Cluster
// whose size wasn't written down.
const TOP_LEVEL = new Set([
  0x1f43b675, 0x1c53bb6b, 0x1043a770, 0x1254c367, 0x1941a469, 0x114d9b74, 0x1549a966, 0x1654ae6b
]);

const TEXT_CODECS = {
  "S_TEXT/UTF8": "srt",
  "S_TEXT/ASCII": "srt",
  "S_TEXT/ASS": "ass",
  "S_TEXT/SSA": "ass",
  S_ASS: "ass",
  S_SSA: "ass",
  "S_TEXT/WEBVTT": "vtt"
};

const CHUNK = 2 * 1024 * 1024;
const MAX_CUES_PER_TRACK = 20000;
const MAX_TRACKS = 12;

// Buffered reads over `readAt(position, length) -> Promise<Uint8Array>`.
class Reader {
  constructor(readAt, size) {
    this.readAt = readAt;
    this.size = size;
    this.start = 0;
    this.bytes = new Uint8Array(0);
  }
  async bytesAt(pos, length) {
    if (pos >= this.start && pos + length <= this.start + this.bytes.length) {
      return this.bytes.subarray(pos - this.start, pos - this.start + length);
    }
    const want = Math.min(Math.max(length, CHUNK), Math.max(0, this.size - pos));
    if (want <= 0) return new Uint8Array(0);
    this.bytes = await this.readAt(pos, want);
    this.start = pos;
    return this.bytes.subarray(0, Math.min(length, this.bytes.length));
  }
}

// EBML variable-length numbers.
function vint(bytes, at, keepMarker) {
  const first = bytes[at];
  if (first === undefined || first === 0) return null;
  let length = 1;
  while (length <= 8 && !(first & (0x80 >> (length - 1)))) length += 1;
  if (length > 8 || at + length > bytes.length) return null;
  let value = keepMarker ? first : first & (0xff >> length);
  let allOnes = value === 0xff >> length;
  for (let i = 1; i < length; i += 1) {
    value = value * 256 + bytes[at + i];
    if (bytes[at + i] !== 0xff) allOnes = false;
  }
  return { value, length, unknown: !keepMarker && allOnes };
}

async function header(reader, pos) {
  const bytes = await reader.bytesAt(pos, 12);
  const id = vint(bytes, 0, true);
  if (!id) return null;
  const size = vint(bytes, id.length, false);
  if (!size) return null;
  return {
    id: id.value,
    size: size.unknown ? -1 : size.value,
    dataStart: pos + id.length + size.length
  };
}

function uint(bytes) {
  let n = 0;
  for (const b of bytes) n = n * 256 + b;
  return n;
}
const utf8 = new TextDecoder("utf-8");
const text = (bytes) => utf8.decode(bytes).replace(/\0+$/, "");

// The children of an element as [{ id, size, dataStart }].
async function children(reader, start, end) {
  const out = [];
  let pos = start;
  while (pos < end) {
    const h = await header(reader, pos);
    if (!h || h.size < 0) break;
    out.push(h);
    pos = h.dataStart + h.size;
  }
  return out;
}

async function readTracks(reader, start, end) {
  const tracks = new Map();
  for (const entry of await children(reader, start, end)) {
    if (entry.id !== ID.TrackEntry) continue;
    const t = { number: 0, type: 0, codec: "", lang: "eng", name: "", forced: false };
    let encoding = null;
    for (const c of await children(reader, entry.dataStart, entry.dataStart + entry.size)) {
      if (c.size > 1024 * 1024) continue;
      const data = await reader.bytesAt(c.dataStart, c.size);
      if (c.id === ID.TrackNumber) t.number = uint(data);
      else if (c.id === ID.TrackType) t.type = uint(data);
      else if (c.id === ID.CodecID) t.codec = text(data);
      else if (c.id === ID.Language) t.lang = text(data) || t.lang;
      else if (c.id === ID.LanguageBCP47) t.bcp47 = text(data);
      else if (c.id === ID.Name) t.name = text(data);
      else if (c.id === ID.FlagForced) t.forced = uint(data) === 1;
      else if (c.id === ID.FlagDefault) t.isDefault = uint(data) === 1;
      else if (c.id === ID.CodecPrivate) t.codecPrivate = text(data);
      else if (c.id === ID.ContentEncodings)
        encoding = await readEncoding(reader, c.dataStart, c.dataStart + c.size);
    }
    const kind = TEXT_CODECS[t.codec];
    if (t.type !== 17 || !t.number) continue;
    if (!kind) {
      tracks.set(t.number, { ...t, kind: "", skipped: true });
      continue;
    }
    if (tracks.size < MAX_TRACKS) tracks.set(t.number, { ...t, kind, encoding, cues: [] });
  }
  return tracks;
}

// Matroska can compress each block (zlib) or strip bytes common to all of
// them ("header stripping").
async function readEncoding(reader, start, end) {
  for (const enc of await children(reader, start, end)) {
    if (enc.id !== ID.ContentEncoding) continue;
    for (const c of await children(reader, enc.dataStart, enc.dataStart + enc.size)) {
      if (c.id !== ID.ContentCompression) continue;
      let algo = 0;
      let settings = null;
      for (const d of await children(reader, c.dataStart, c.dataStart + c.size)) {
        const data = await reader.bytesAt(d.dataStart, d.size);
        if (d.id === ID.ContentCompAlgo) algo = uint(data);
        else if (d.id === ID.ContentCompSettings) settings = data.slice();
      }
      return { algo, settings };
    }
  }
  return null;
}

async function inflate(bytes) {
  if (typeof DecompressionStream !== "function") return null;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function decodePayload(track, payload) {
  const enc = track.encoding;
  if (!enc) return payload;
  if (enc.algo === 3 && enc.settings) {
    const out = new Uint8Array(enc.settings.length + payload.length);
    out.set(enc.settings);
    out.set(payload, enc.settings.length);
    return out;
  }
  if (enc.algo === 0) {
    try {
      return await inflate(payload);
    } catch (_) {
      return null;
    }
  }
  return null; // bzlib and lzo aren't used for subtitles in practice
}

// The text of one subtitle block, without styling.
export function cleanCueText(kind, raw) {
  let value = String(raw || "").replace(/\r/g, "");
  if (kind === "ass") {
    // ReadOrder, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text
    const parts = value.split(",");
    value = parts.length > 8 ? parts.slice(8).join(",") : value;
    value = value
      .replace(/\{[^}]*\}/g, "")
      .replace(/\\[Nn]/g, "\n")
      .replace(/\\h/g, " ");
    if (/^m\s+-?\d/.test(value.trim())) return ""; // a drawing, not words
  }
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

async function readBlock(reader, tracks, pos, size, clusterTime, scale, duration) {
  const head = await reader.bytesAt(pos, Math.min(size, 12));
  const track = vint(head, 0, false);
  if (!track) return;
  const t = tracks.get(track.value);
  if (!t || t.skipped || t.cues.length >= MAX_CUES_PER_TRACK) return;
  const rel = (head[track.length] << 8) | head[track.length + 1];
  const relative = rel & 0x8000 ? rel - 0x10000 : rel;
  const flags = head[track.length + 2];
  if (flags & 0x06) return; // laced: not used for subtitles
  const start = track.length + 3;
  if (size <= start || size > 512 * 1024) return;
  const payload = (await reader.bytesAt(pos + start, size - start)).slice();
  const decoded = await decodePayload(t, payload);
  if (!decoded) return;
  const words = cleanCueText(t.kind, text(decoded));
  if (!words) return;
  const at = ((clusterTime + relative) * scale) / 1e9;
  const length = duration > 0 ? (duration * scale) / 1e9 : 0;
  t.cues.push({ start: at, end: length ? at + length : 0, text: words });
}

// All text subtitle tracks in the file:
// [{ lang, name, forced, isDefault, codec, cues: [{ start, end, text }] }].
// Picture subtitles are counted in `skipped`.
export async function extractMkvSubtitles(readAt, size, { onProgress } = {}) {
  const reader = new Reader(readAt, size);
  const ebml = await header(reader, 0);
  if (!ebml || ebml.id !== ID.EBML) return { tracks: [], skipped: 0 };
  const segment = await header(reader, ebml.dataStart + ebml.size);
  if (!segment || segment.id !== ID.Segment) return { tracks: [], skipped: 0 };
  const segEnd = segment.size < 0 ? size : Math.min(size, segment.dataStart + segment.size);
  let scale = 1000000;
  let tracks = null;
  let pos = segment.dataStart;
  let lastReport = 0;
  while (pos < segEnd) {
    const h = await header(reader, pos);
    if (!h) break;
    if (h.id === ID.Info && h.size > 0) {
      for (const c of await children(reader, h.dataStart, h.dataStart + h.size)) {
        if (c.id === ID.TimecodeScale) scale = uint(await reader.bytesAt(c.dataStart, c.size));
      }
    } else if (h.id === ID.Tracks && h.size > 0) {
      tracks = await readTracks(reader, h.dataStart, h.dataStart + h.size);
      // Nothing to look for: don't read the rest of the file.
      if (![...tracks.values()].some((t) => !t.skipped)) break;
    } else if (h.id === ID.Cluster) {
      if (!tracks) break;
      pos = await readCluster(reader, tracks, h, segEnd, scale);
      if (onProgress && pos - lastReport > 64 * 1024 * 1024) {
        lastReport = pos;
        onProgress(pos / size);
      }
      continue;
    }
    if (h.size < 0) break;
    pos = h.dataStart + h.size;
  }
  const all = tracks ? [...tracks.values()] : [];
  const found = all
    .filter((t) => !t.skipped)
    .map((t) => ({
      lang: t.lang === "und" && t.bcp47 ? t.bcp47 : t.lang,
      name: t.name,
      forced: t.forced,
      isDefault: !!t.isDefault,
      codec: t.codec,
      cues: finishCues(t.cues)
    }))
    .filter((t) => t.cues.length);
  return { tracks: found, skipped: all.filter((t) => t.skipped).length };
}

// Just the list of text subtitle tracks, read from the start of the file
// (a few small reads, so it works on a stream too):
// [{ lang, name, forced }]. The cues themselves are spread through the whole
// file, so they can only be read from a download (extractMkvSubtitles).
export async function listMkvSubtitleTracks(readAt, size) {
  const reader = new Reader(readAt, size);
  const ebml = await header(reader, 0);
  if (!ebml || ebml.id !== ID.EBML) return [];
  const segment = await header(reader, ebml.dataStart + ebml.size);
  if (!segment || segment.id !== ID.Segment) return [];
  const segEnd = segment.size < 0 ? size : Math.min(size, segment.dataStart + segment.size);
  let pos = segment.dataStart;
  // Tracks comes before the first Cluster; stop there either way.
  for (let i = 0; i < 64 && pos < segEnd; i += 1) {
    const h = await header(reader, pos);
    if (!h || h.id === ID.Cluster || h.size < 0) break;
    if (h.id === ID.Tracks) {
      const tracks = await readTracks(reader, h.dataStart, h.dataStart + h.size);
      return [...tracks.values()]
        .filter((t) => !t.skipped)
        .map((t) => ({
          lang: t.lang === "und" && t.bcp47 ? t.bcp47 : t.lang,
          name: t.name,
          forced: t.forced
        }));
    }
    pos = h.dataStart + h.size;
  }
  return [];
}

// Returns where the next top-level element starts.
async function readCluster(reader, tracks, cluster, segEnd, scale) {
  const end = cluster.size < 0 ? segEnd : cluster.dataStart + cluster.size;
  let pos = cluster.dataStart;
  let clusterTime = 0;
  while (pos < end) {
    const h = await header(reader, pos);
    if (!h) return end;
    if (cluster.size < 0 && TOP_LEVEL.has(h.id)) return pos;
    if (h.size < 0) return end;
    if (h.id === ID.Timecode) clusterTime = uint(await reader.bytesAt(h.dataStart, h.size));
    else if (h.id === ID.SimpleBlock)
      await readBlock(reader, tracks, h.dataStart, h.size, clusterTime, scale, 0);
    else if (h.id === ID.BlockGroup) {
      let block = null;
      let duration = 0;
      for (const c of await children(reader, h.dataStart, h.dataStart + h.size)) {
        if (c.id === ID.Block) block = c;
        else if (c.id === ID.BlockDuration)
          duration = uint(await reader.bytesAt(c.dataStart, c.size));
      }
      if (block)
        await readBlock(reader, tracks, block.dataStart, block.size, clusterTime, scale, duration);
    }
    pos = h.dataStart + h.size;
  }
  return end;
}

// Sorted, with an end time for every cue, and lines shown at the same time
// put together.
function finishCues(cues) {
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  for (let i = 0; i < sorted.length; i += 1) {
    const cue = sorted[i];
    if (cue.end > cue.start) continue;
    const next = sorted.slice(i + 1).find((c) => c.start > cue.start);
    cue.end = Math.min(cue.start + 8, next ? next.start : cue.start + 4);
  }
  const merged = [];
  for (const cue of sorted) {
    const last = merged[merged.length - 1];
    if (last && last.start === cue.start && last.end === cue.end) {
      if (!last.text.split("\n").includes(cue.text)) last.text += `\n${cue.text}`;
    } else merged.push({ ...cue });
  }
  return merged;
}

function stamp(seconds) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

// Cues as an SRT file, which the player reads like any other subtitle.
export function cuesToSrt(cues) {
  return cues
    .map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`)
    .join("\n");
}
