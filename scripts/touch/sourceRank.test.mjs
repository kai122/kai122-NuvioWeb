// Tests for app/js/sourceRank.js: which sources come first for a device,
// from the resolution, size and seeders that add-ons put in their titles.
import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyStreamsMessage,
  rankSources,
  streamInfo,
  targetResolution
} from "../../app/js/sourceRank.js";

const s = (title, extra = {}) => ({
  stream: { name: "Add-on", title, url: "https://x/v", ...extra }
});
const titles = (list) => list.map((item) => item.stream.title);

test("streamInfo reads resolution, size and seeders from a Torrentio-style title", () => {
  const info = streamInfo({ title: "Show.S01E02.1080p.WEB-DL\n👤 45 💾 2.3 GB ⚙️ Site" });
  assert.equal(info.res, 1080);
  assert.equal(Math.round(info.bytes / 1024 ** 2), Math.round(2.3 * 1024));
  assert.equal(info.seeders, 45);
});

test("streamInfo knows 4K, UHD and 2160p, and prefers the add-on's file size hint", () => {
  assert.equal(streamInfo({ title: "Movie 4K HDR" }).res, 2160);
  assert.equal(streamInfo({ name: "UHD", title: "x" }).res, 2160);
  const hinted = streamInfo({ title: "2160p 💾 40 GB", behaviorHints: { videoSize: 5e9 } });
  assert.equal(hinted.bytes, 5e9);
});

test("streamInfo has no size for a season pack and no seeders when none are shown", () => {
  const pack = streamInfo({ title: "Show S01 Complete 1080p 💾 30 GB" });
  assert.equal(pack.bytes, 0);
  assert.equal(pack.seeders, null);
});

test("targetResolution: 1080p on the iPad and 4K on the TV unless set", () => {
  assert.equal(targetResolution("auto", false), 1080);
  assert.equal(targetResolution("auto", true), 2160);
  assert.equal(targetResolution("720", true), 720);
  assert.equal(targetResolution("addon", true), 0);
});

test("iPad: smallest well-seeded 1080p first, 4K after the lower ones", () => {
  const list = [
    s("A 2160p 👤 90 💾 9 GB"),
    s("B 1080p 👤 50 💾 4 GB"),
    s("C 1080p 👤 60 💾 1.5 GB"),
    s("D 720p 👤 80 💾 700 MB")
  ];
  assert.deepEqual(titles(rankSources(list, { target: 1080, preferSmall: true })), [
    "C 1080p 👤 60 💾 1.5 GB",
    "B 1080p 👤 50 💾 4 GB",
    "D 720p 👤 80 💾 700 MB",
    "A 2160p 👤 90 💾 9 GB"
  ]);
});

test("TV: smallest well-seeded 4K first, then the smallest 1080p", () => {
  const list = [
    s("A 1080p 👤 50 💾 3 GB"),
    s("B 2160p 👤 40 💾 20 GB"),
    s("C 2160p 👤 30 💾 8 GB"),
    s("D 1080p 👤 70 💾 1.8 GB")
  ];
  assert.deepEqual(titles(rankSources(list, { target: 2160, preferSmall: true })), [
    "C 2160p 👤 30 💾 8 GB",
    "B 2160p 👤 40 💾 20 GB",
    "D 1080p 👤 70 💾 1.8 GB",
    "A 1080p 👤 50 💾 3 GB"
  ]);
});

test("a source with almost no seeders goes after every healthy one", () => {
  const list = [s("A 1080p 👤 1 💾 900 MB"), s("B 1080p 👤 40 💾 3 GB"), s("C 720p 👤 30 💾 1 GB")];
  assert.deepEqual(titles(rankSources(list, { target: 1080, preferSmall: true })), [
    "B 1080p 👤 40 💾 3 GB",
    "C 720p 👤 30 💾 1 GB",
    "A 1080p 👤 1 💾 900 MB"
  ]);
});

test("seeders weigh against size: a slightly bigger file with many more seeders wins", () => {
  const list = [s("A 1080p 👤 6 💾 1.8 GB"), s("B 1080p 👤 120 💾 2.0 GB")];
  const ranked = titles(rankSources(list, { target: 1080, preferSmall: true }));
  assert.equal(ranked[0], "B 1080p 👤 120 💾 2.0 GB");
});

test("with Prefer smaller files off, the add-on's order is kept inside a resolution", () => {
  const list = [s("A 1080p 💾 4 GB"), s("B 1080p 💾 1 GB"), s("C 2160p 💾 10 GB")];
  assert.deepEqual(titles(rankSources(list, { target: 1080, preferSmall: false })), [
    "A 1080p 💾 4 GB",
    "B 1080p 💾 1 GB",
    "C 2160p 💾 10 GB"
  ]);
});

test("camera recordings go last and 'Add-on order' changes nothing", () => {
  const list = [s("A 1080p HDCAM 💾 700 MB"), s("B 1080p 💾 2 GB")];
  assert.equal(
    titles(rankSources(list, { target: 1080, preferSmall: true }))[0],
    "B 1080p 💾 2 GB"
  );
  assert.deepEqual(rankSources(list, { target: 0, preferSmall: true }), list);
});

test("sizes without a resolution or size keep their place after the sized ones", () => {
  const list = [s("A 1080p"), s("B 1080p 💾 2 GB"), s("C no info")];
  assert.deepEqual(titles(rankSources(list, { target: 1080, preferSmall: true })), [
    "B 1080p 💾 2 GB",
    "A 1080p",
    "C no info"
  ]);
});

test("emptyStreamsMessage: every add-on failing reads as a connection problem", () => {
  const failed = { addon: {}, streams: [], error: new Error("Failed to fetch") };
  const empty = { addon: {}, streams: [] };
  assert.equal(
    emptyStreamsMessage([failed, failed]),
    "Couldn't reach your stream add-ons. Check your connection and choose Refresh."
  );
  assert.equal(emptyStreamsMessage([failed, empty]), "No streams found for this title.");
  assert.equal(emptyStreamsMessage([empty]), "No streams found for this title.");
});
