// Tests for reading built-in MKV subtitles (run with: node --test scripts/touch).
// The test files are built here, element by element, so no video tools are
// needed.
import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import {
  extractMkvSubtitles,
  listMkvSubtitleTracks,
  cuesToSrt,
  cleanCueText
} from "../../app/js/mkvsubs.js";
import { parseAnySubtitles } from "../../app/js/subtitles.js";

const enc = new TextEncoder();
const bytes = (...parts) => Buffer.concat(parts.map((p) => Buffer.from(p)));

function idBytes(id) {
  const out = [];
  let n = id;
  while (n > 0) {
    out.unshift(n & 0xff);
    n = Math.floor(n / 256);
  }
  return out;
}
function sizeBytes(size) {
  if (size < 0) return [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]; // unknown
  // Always 4 bytes: simple and valid.
  return [0x10 | ((size >> 24) & 0x0f), (size >> 16) & 0xff, (size >> 8) & 0xff, size & 0xff];
}
const el = (id, ...content) => {
  const body = bytes(...content);
  return bytes(idBytes(id), sizeBytes(body.length), body);
};
const elUnknown = (id, ...content) => bytes(idBytes(id), sizeBytes(-1), bytes(...content));
const u = (n, width = 1) => {
  const out = [];
  for (let i = width - 1; i >= 0; i -= 1) out.push(Math.floor(n / 256 ** i) & 0xff);
  return out;
};
const str = (s) => enc.encode(s);

function block(track, relative, payload, flags = 0x80) {
  return bytes([0x80 | track], u(relative & 0xffff, 2), [flags], payload);
}

function track({ number, type, codec, lang, name, forced, extra = [] }) {
  return el(
    0xae,
    el(0xd7, [number]),
    el(0x83, [type]),
    el(0x86, str(codec)),
    lang ? el(0x22b59c, str(lang)) : [],
    name ? el(0x536e, str(name)) : [],
    forced ? el(0x55aa, [1]) : [],
    ...extra
  );
}

function file({ unknownCluster = false } = {}) {
  const tracks = el(
    0x1654ae6b,
    track({ number: 1, type: 1, codec: "V_MPEG4/ISO/AVC" }),
    track({ number: 2, type: 17, codec: "S_TEXT/UTF8", lang: "eng" }),
    track({ number: 3, type: 17, codec: "S_TEXT/ASS", lang: "fre", name: "Full" }),
    track({ number: 4, type: 17, codec: "S_HDMV/PGS", lang: "ger" }),
    track({
      number: 5,
      type: 17,
      codec: "S_TEXT/UTF8",
      lang: "spa",
      forced: true,
      // zlib-compressed blocks
      extra: [el(0x6d80, el(0x6240, el(0x5034, el(0x4254, [0]))))]
    }),
    track({
      number: 6,
      type: 17,
      codec: "S_TEXT/UTF8",
      lang: "ita",
      // header stripping: "Ciao " is left out of every block
      extra: [el(0x6d80, el(0x6240, el(0x5034, el(0x4254, [3]), el(0x4255, str("Ciao ")))))]
    })
  );
  const video = new Uint8Array(3000).fill(7);
  const clusterBody = [
    el(0xe7, u(1000, 2)), // cluster at 1 s
    el(0xa3, block(1, 0, video)),
    el(0xa0, el(0xa1, block(2, 0, str("Hello <i>there</i>"), 0)), el(0x9b, u(1500, 2))),
    el(
      0xa0,
      el(0xa1, block(3, 500, str("0,0,Default,,0,0,0,,{\\i1}Bonjour{\\i0}\\Nle monde"), 0)),
      el(0x9b, u(1000, 2))
    ),
    el(0xa3, block(4, 0, new Uint8Array([1, 2, 3, 4]))),
    el(0xa0, el(0xa1, block(5, 200, deflateSync(Buffer.from("Hola")), 0)), el(0x9b, [200])),
    el(0xa3, block(6, 300, str("amici"))),
    el(0xa3, block(1, 40, video))
  ];
  const cluster2Body = [
    el(0xe7, u(5000, 2)),
    el(0xa3, block(2, 0, str("Second line"))),
    el(0xa3, block(2, 2000, str("Third")))
  ];
  const cluster = unknownCluster ? elUnknown : el;
  const segment = elUnknown(
    0x18538067,
    el(0x1549a966, el(0x2ad7b1, u(1000000, 3))),
    tracks,
    cluster(0x1f43b675, ...clusterBody),
    cluster(0x1f43b675, ...cluster2Body),
    el(0x1c53bb6b, [0xbb, 0x80])
  );
  const header = el(0x1a45dfa3, el(0x4282, str("matroska")));
  return bytes(header, segment);
}

const readerFor = (buf) => async (pos, len) =>
  new Uint8Array(buf.buffer, buf.byteOffset + pos, Math.max(0, Math.min(len, buf.length - pos)));

for (const unknownCluster of [false, true]) {
  test(`built-in text subtitles are read (cluster size ${unknownCluster ? "unknown" : "known"})`, async () => {
    const buf = file({ unknownCluster });
    const { tracks, skipped } = await extractMkvSubtitles(readerFor(buf), buf.length);
    assert.equal(skipped, 1, "the picture subtitles are counted, not read");
    const byLang = Object.fromEntries(tracks.map((t) => [t.lang, t]));
    assert.deepEqual(Object.keys(byLang).sort(), ["eng", "fre", "ita", "spa"]);

    assert.deepEqual(byLang.eng.cues, [
      { start: 1, end: 2.5, text: "Hello <i>there</i>" },
      { start: 5, end: 7, text: "Second line" },
      { start: 7, end: 11, text: "Third" }
    ]);
    assert.deepEqual(byLang.fre.cues, [{ start: 1.5, end: 2.5, text: "Bonjour\nle monde" }]);
    assert.equal(byLang.fre.name, "Full");
    assert.equal(byLang.spa.forced, true);
    assert.deepEqual(byLang.spa.cues, [{ start: 1.2, end: 1.4, text: "Hola" }]);
    assert.equal(byLang.ita.cues[0].text, "Ciao amici");
  });
}

test("the SRT made from them reads back the same", async () => {
  const buf = file();
  const { tracks } = await extractMkvSubtitles(readerFor(buf), buf.length);
  const eng = tracks.find((t) => t.lang === "eng");
  const srt = cuesToSrt(eng.cues);
  assert.match(srt, /^1\n00:00:01,000 --> 00:00:02,500\nHello <i>there<\/i>\n/);
  const back = parseAnySubtitles(srt);
  assert.equal(back.length, 3);
  assert.equal(back[1].start, 5);
  assert.equal(back[2].end, 11);
});

test("files without text subtitles stop early and return nothing", async () => {
  const tracks = el(0x1654ae6b, track({ number: 1, type: 1, codec: "V_MPEG4/ISO/AVC" }));
  const buf = bytes(
    el(0x1a45dfa3, el(0x4282, str("matroska"))),
    elUnknown(0x18538067, tracks, el(0x1f43b675, el(0xe7, [0])))
  );
  let reads = 0;
  const read = readerFor(buf);
  const result = await extractMkvSubtitles(async (p, l) => {
    reads += 1;
    return read(p, l);
  }, buf.length);
  assert.deepEqual(result, { tracks: [], skipped: 0 });
  assert.ok(reads <= 2);
});

test("not an MKV", async () => {
  const buf = Buffer.from("this is an mp4, honest");
  assert.deepEqual(await extractMkvSubtitles(readerFor(buf), buf.length), {
    tracks: [],
    skipped: 0
  });
});

test("ASS styling and drawings are dropped", () => {
  assert.equal(cleanCueText("ass", "1,0,Sign,,0,0,0,,m 0 0 l 100 0 100 100"), "");
  assert.equal(
    cleanCueText("ass", "1,0,Default,,0,0,0,,Hi,{\\b1}you{\\b0}\\hthere"),
    "Hi,you there"
  );
  assert.equal(cleanCueText("srt", "  one \r\n\n two "), "one\ntwo");
});

test("the built-in subtitle list is read from the start of the file only", async () => {
  const buf = file();
  let furthest = 0;
  const readAt = async (pos, len) => {
    furthest = Math.max(furthest, pos);
    return new Uint8Array(buf.subarray(pos, pos + len));
  };
  const list = await listMkvSubtitleTracks(readAt, buf.length);
  assert.deepEqual(
    list.map((t) => [t.lang, t.forced]),
    [
      ["eng", false],
      ["fre", false],
      ["spa", true],
      ["ita", false]
    ]
  );
  assert.equal(list[1].name, "Full");
  // Nothing past the first read: the clusters aren't touched.
  assert.equal(furthest, 0);
});

test("the built-in subtitle list of something that isn't an MKV is empty", async () => {
  const buf = Buffer.from("not a matroska file at all, just some text");
  assert.deepEqual(await listMkvSubtitleTracks(readerFor(buf), buf.length), []);
});
