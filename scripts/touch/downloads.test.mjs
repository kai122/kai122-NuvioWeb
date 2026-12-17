// Tests for offline downloads (run with: node --test scripts/touch).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expectedBytes,
  formatBytes,
  canDownloadUrl,
  totalFromResponse,
  rangeStart,
  containerOf,
  downloadId,
  nextDownloaded,
  followingEpisodes,
  sortDownloads,
  groupDownloads,
  groupProgress,
  encodeSkip,
  decodeSkip,
  needsSkipLookup,
  absoluteEpisodeOf,
  MIN_VIDEO_BYTES
} from "../../app/js/downloadsCore.js";
import { appFiles, withFiles } from "./sw-files.mjs";

test("expected size from hints or the description", () => {
  assert.equal(expectedBytes({ behaviorHints: { videoSize: 1234567890 } }), 1234567890);
  assert.equal(
    expectedBytes({ title: "Show.S01E01.1080p\n💾 1.5 GB" }),
    Math.round(1.5 * 1024 ** 3)
  );
  assert.equal(expectedBytes({ description: "size 700,5 MB" }), Math.round(700.5 * 1024 ** 2));
  assert.equal(expectedBytes({ title: "no size here" }), 0);
});

test("sizes read naturally", () => {
  assert.equal(formatBytes(1.5 * 1024 ** 3), "1.5 GB");
  assert.equal(formatBytes(12 * 1024 ** 3), "12 GB");
  assert.equal(formatBytes(300 * 1024 ** 2), "300 MB");
});

test("playlists can't be downloaded, files can", () => {
  assert.equal(canDownloadUrl("https://x.example/video.mkv"), true);
  assert.equal(canDownloadUrl("https://x.example/master.m3u8"), false);
  assert.equal(canDownloadUrl("https://x.example/hls/abc"), false);
  assert.equal(canDownloadUrl("ftp://x.example/a.mp4"), false);
});

test("total size from a resumed or a full answer", () => {
  assert.equal(totalFromResponse(206, "bytes 1000-4999/5000", "4000", 1000), 5000);
  assert.equal(totalFromResponse(206, "", "4000", 1000), 5000);
  assert.equal(totalFromResponse(200, null, "5000", 0), 5000);
  assert.equal(totalFromResponse(200, null, null, 0), 0);
  assert.equal(rangeStart("bytes 1000-4999/5000"), 1000);
  assert.equal(rangeStart(""), -1);
});

test("container from the first bytes", () => {
  assert.equal(containerOf([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]), "mkv");
  assert.equal(containerOf([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]), "mp4");
  assert.equal(containerOf([0x3c, 0x68, 0x74, 0x6d]), "");
});

test("ids are safe file names", () => {
  const id = downloadId("tt0903747:1:2", 1000);
  assert.match(id, /^[a-z0-9-]+$/i);
  assert.ok(id.startsWith("tt0903747-1-2-"));
});

const ep = (season, episode, extra = {}) => ({
  id: `e${season}-${episode}`,
  videoId: `tt1:${season}:${episode}`,
  metaId: "tt1",
  season,
  episode,
  status: "done",
  ...extra
});

test("next downloaded episode is the next one in order", () => {
  const list = [ep(1, 5), ep(1, 3), ep(2, 1), ep(1, 4, { status: "downloading" }), ep(0, 1)];
  assert.equal(nextDownloaded(list, ep(1, 2)).id, "e1-3");
  assert.equal(nextDownloaded(list, ep(1, 3)).id, "e1-5");
  assert.equal(nextDownloaded(list, ep(1, 5)).id, "e2-1");
  assert.equal(nextDownloaded(list, ep(2, 1)), null);
  assert.equal(nextDownloaded(list, { metaId: "tt1" }), null);
});

test("following episodes: next N or rest of the season", () => {
  const episodes = [
    { id: "s0e1", season: 0, episode: 1 },
    { id: "a", season: 1, episode: 1 },
    { id: "b", season: 1, episode: 2 },
    { id: "c", season: 1, episode: 3 },
    { id: "d", season: 2, episode: 1 }
  ];
  assert.deepEqual(
    followingEpisodes(episodes, "a", 2).map((v) => v.id),
    ["b", "c"]
  );
  assert.deepEqual(
    followingEpisodes(episodes, "a", "season").map((v) => v.id),
    ["b", "c"]
  );
  assert.deepEqual(
    followingEpisodes(episodes, "c", 5).map((v) => v.id),
    ["d"]
  );
  assert.deepEqual(
    followingEpisodes(episodes, "a", 5, (v) => v.id !== "c").map((v) => v.id),
    ["b", "d"]
  );
  assert.deepEqual(followingEpisodes(episodes, "zzz", 2), []);
});

test("downloads page groups shows and orders episodes", () => {
  const list = [
    { id: "m", metaId: "movie", addedAt: 5 },
    { id: "x2", metaId: "show", season: 1, episode: 2, addedAt: 3 },
    { id: "x1", metaId: "show", season: 1, episode: 1, addedAt: 2 }
  ];
  assert.deepEqual(
    sortDownloads(list).map((e) => e.id),
    ["m", "x1", "x2"]
  );
});

test("downloads tab: one card per show or film, newest first", () => {
  const list = [
    { id: "a1", metaId: "show", name: "Show", season: 1, episode: 2, addedAt: 5 },
    { id: "m", metaId: "film", name: "Film", season: null, addedAt: 9 },
    { id: "a2", metaId: "show", name: "Show", season: 1, episode: 1, addedAt: 3 },
    { id: "lone", name: "No meta", addedAt: 1 }
  ];
  const groups = groupDownloads(list);
  assert.deepEqual(
    groups.map((g) => [g.key, g.isShow, g.items.map((e) => e.id)]),
    [
      ["film", false, ["m"]],
      ["show", true, ["a2", "a1"]],
      ["lone", false, ["lone"]]
    ]
  );
});

test("a show card's progress counts only what isn't finished", () => {
  const p = groupProgress([
    { status: "done", received: 500, total: 500 },
    { status: "downloading", received: 50, total: 100 },
    { status: "queued", received: 0, expected: 100 }
  ]);
  assert.equal(p.pending, 2);
  assert.equal(p.downloading, 1);
  assert.equal(p.queued, 1);
  assert.equal(p.ratio, 0.25);
  assert.equal(groupProgress([{ status: "done", received: 1, total: 1 }]).pending, 0);
  // Unknown sizes count as average-sized and empty.
  assert.equal(
    groupProgress([
      { status: "downloading", received: 50, total: 100 },
      { status: "queued", received: 0 }
    ]).ratio,
    0.25
  );
});

test("status clips are smaller than the minimum", () => {
  assert.ok(MIN_VIDEO_BYTES >= 10 * 1024 * 1024);
});

test("service worker file list covers the app, not launch images", () => {
  const dir = mkdtempSync(join(tmpdir(), "nuvio-app-"));
  try {
    mkdirSync(join(dir, "js"));
    mkdirSync(join(dir, "splash"));
    for (const f of ["index.html", "sw.js", "js/main.js", "splash/a.png", "vendor.LICENSE.txt"])
      writeFileSync(join(dir, f), "x");
    const files = appFiles(dir);
    assert.ok(files.includes("index.html"));
    assert.ok(files.includes("js/main.js"));
    assert.ok(files.includes("../assets/pwa/icon-192.png"));
    assert.ok(!files.includes("sw.js"));
    assert.ok(!files.some((f) => f.startsWith("splash/")));
    assert.ok(!files.some((f) => /LICENSE/.test(f)));
    assert.equal(withFiles("const FILES = [];\nx", ["a.js"]), 'const FILES = ["a.js"];\nx');
    assert.throws(() => withFiles("nothing", []));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("offline saving is allowed on a page without the worker-only file writer", async () => {
  const { canSaveOffline } = await import("../../app/js/downloadsCore.js");
  // Like Safari's page: storage and workers, but no createSyncAccessHandle here.
  function FileSystemFileHandle() {}
  const page = {
    Worker: function Worker() {},
    FileSystemFileHandle,
    navigator: { storage: { getDirectory: async () => ({}) } }
  };
  assert.equal(canSaveOffline(page), true);
  assert.equal(canSaveOffline({ Worker: page.Worker, navigator: {} }), false);
  assert.equal(canSaveOffline({ navigator: page.navigator }), false);
});

test("says why downloads can't work on a device", async () => {
  const { offlineSaveProblem } = await import("../../app/js/downloadsCore.js");
  const storage = { getDirectory: async () => ({}) };
  assert.equal(offlineSaveProblem({ Worker() {}, navigator: { storage } }), "");
  assert.match(offlineSaveProblem({ navigator: { storage } }), /background downloads/);
  assert.match(offlineSaveProblem({ Worker() {}, navigator: {} }), /private file storage/);
});

test("skip times survive being saved in the downloads list", () => {
  const found = [
    { kind: "intro", start: 60, end: 150 },
    { kind: "credits", start: 1300, end: Infinity }
  ];
  const stored = JSON.parse(JSON.stringify({ skip: encodeSkip(found) })).skip;
  assert.deepEqual(stored[1], { kind: "credits", start: 1300, end: null });
  assert.deepEqual(decodeSkip(stored), found);
});

test("damaged saved skip times are dropped, the rest kept in order", () => {
  const saved = [
    { kind: "credits", start: 1300, end: 1400 },
    { kind: "intro", start: 0, end: 90 },
    { kind: "recap", start: null, end: 30 },
    { kind: "intro", start: 50, end: 40 },
    { start: 5, end: 10 },
    null,
    "junk"
  ];
  assert.deepEqual(decodeSkip(saved), [
    { kind: "intro", start: 0, end: 90 },
    { kind: "credits", start: 1300, end: 1400 }
  ]);
  assert.deepEqual(decodeSkip(undefined), []);
  assert.deepEqual(encodeSkip(null), []);
});

test("skip times are looked up once, and again later only if none were found", () => {
  const hour = 60 * 60 * 1000;
  const now = 100 * hour;
  assert.equal(needsSkipLookup({ status: "done" }, now), true);
  assert.equal(needsSkipLookup({ status: "queued" }, now), true);
  assert.equal(needsSkipLookup({ status: "failed" }, now), false);
  const found = { status: "done", skip: [{ kind: "intro", start: 1, end: 2 }], skipAt: 0 };
  assert.equal(needsSkipLookup(found, now), false);
  assert.equal(needsSkipLookup({ status: "done", skip: [], skipAt: now - hour }, now), false);
  assert.equal(needsSkipLookup({ status: "done", skip: [], skipAt: now - 7 * hour }, now), true);
});

test("absolute episode number counts from the first episode, specials left out", () => {
  const videos = [
    { id: "s2e1", season: 2, episode: 1 },
    { id: "s0e1", season: 0, episode: 1 },
    { id: "s1e2", season: 1, number: 2 },
    { id: "s1e1", season: 1, episode: 1 }
  ];
  assert.equal(absoluteEpisodeOf(videos, "s2e1"), 3);
  assert.equal(absoluteEpisodeOf(videos, "s1e1"), 1);
  assert.equal(absoluteEpisodeOf(videos, "s0e1"), 0);
  assert.equal(absoluteEpisodeOf(undefined, "x"), 0);
});
