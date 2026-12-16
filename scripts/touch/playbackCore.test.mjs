// Tests for app/js/playbackCore.js: how a source plays (the browser's own
// player, hls.js or the MKV repackager) and which sources a TV avoids.
import test from "node:test";
import assert from "node:assert/strict";
import { looksHls, mkvByName, playMethod, tvOrder, tvPenalty } from "../../app/js/playbackCore.js";

const HLS = "https://x/a.m3u8";

test("playMethod uses hls.js for HLS when the browser can't play it but has MSE", () => {
  assert.equal(playMethod({ url: HLS, mkv: false, canNativeHls: false, hasMse: true }), "hlsjs");
});

test("playMethod leaves HLS to the browser when it plays HLS itself (the iPad)", () => {
  assert.equal(playMethod({ url: HLS, mkv: false, canNativeHls: true, hasMse: true }), "native");
});

test("playMethod sends MKVs to the repackager", () => {
  assert.equal(
    playMethod({ url: "https://x/a.mkv", mkv: true, canNativeHls: false, hasMse: true }),
    "remux"
  );
});

test("playMethod falls back to the browser for HLS when there is no MSE", () => {
  assert.equal(playMethod({ url: HLS, mkv: false, canNativeHls: false, hasMse: false }), "native");
});

test("playMethod plays an MP4 directly", () => {
  assert.equal(
    playMethod({ url: "https://x/a.mp4", mkv: false, canNativeHls: false, hasMse: true }),
    "native"
  );
});

test("looksHls spots .m3u8 links and /hls/ paths", () => {
  assert.equal(looksHls("https://h/hls/abc"), true);
  assert.equal(looksHls("https://h/a.m3u8?token=1"), true);
  assert.equal(looksHls("https://h/a.M3U8"), true);
  assert.equal(looksHls("https://h/a.mp4"), false);
  assert.equal(looksHls(""), false);
});

test("tvPenalty: Dolby Vision 2, AV1 1, others 0", () => {
  assert.equal(tvPenalty({ title: "4K DV HDR" }), 2);
  assert.equal(tvPenalty({ description: "2160p Dolby Vision" }), 2);
  assert.equal(tvPenalty({ behaviorHints: { filename: "Show.S01E01.DoVi.mkv" } }), 2);
  assert.equal(tvPenalty({ name: "AV1 1080p" }), 1);
  assert.equal(tvPenalty({ title: "1080p x264" }), 0);
  assert.equal(tvPenalty({ title: "DVD rip" }), 0);
  assert.equal(tvPenalty(null), 0);
});

test("playMethod on the TV uses hls.js even when the browser says it may play HLS", () => {
  // VIDAA's browser can answer "maybe" for HLS and then fail to play it.
  assert.equal(
    playMethod({ url: HLS, mkv: false, canNativeHls: true, hasMse: true, tv: true }),
    "hlsjs"
  );
  // Without MSE there's nothing else to try.
  assert.equal(
    playMethod({ url: HLS, mkv: false, canNativeHls: true, hasMse: false, tv: true }),
    "native"
  );
});

test("mkvByName spots an MKV by the file name sent with Play on TV", () => {
  const url = "https://debrid.example/dl/abc123";
  assert.equal(mkvByName(url, { filename: "Show.S01E02.mkv" }), true);
  assert.equal(mkvByName(url, { stream: { behaviorHints: { filename: "Movie.2024.mkv" } } }), true);
  assert.equal(mkvByName(url, { streamTitle: "1080p WEB-DL MKV" }), true);
  assert.equal(mkvByName("https://x/a.mkv", {}), true);
  assert.equal(mkvByName(url, { filename: "Movie.mp4" }), false);
  assert.equal(mkvByName(url, null), false);
});

test("tvOrder puts Dolby Vision and AV1 sources last and keeps the rest in order", () => {
  const list = [
    { id: "dv", stream: { title: "2160p DV HDR" } },
    { id: "a", stream: { title: "1080p" } },
    { id: "av1", stream: { title: "1080p AV1" } },
    { id: "b", stream: { title: "720p" } }
  ];
  assert.deepEqual(
    tvOrder(list).map((x) => x.id),
    ["a", "b", "av1", "dv"]
  );
  // The list itself is left as it was.
  assert.equal(list[0].id, "dv");
});

test("isFinished: 95% through, past the next-episode prompt, or into the end credits", async () => {
  const { isFinished } = await import("../../app/js/playbackCore.js");
  const d = 24 * 60;
  assert.equal(isFinished({ time: 0.95 * d, duration: d, threshold: Infinity }), true);
  assert.equal(isFinished({ time: 12 * 60, duration: d, threshold: 0.95 * d }), false);
  // Skip Credits at 21:00 of 24:00, credits from 20:50.
  assert.equal(
    isFinished({ time: 21 * 60, duration: d, threshold: 0.95 * d, creditsStart: 20 * 60 + 50 }),
    true
  );
  // "2 minutes before the end" prompt mode.
  assert.equal(isFinished({ time: 22 * 60 + 1, duration: d, threshold: 22 * 60 }), true);
  assert.equal(isFinished({ time: 30, duration: 0, threshold: Infinity }), false);
});

test("isFinished: an early next-episode prompt doesn't mark a show watched halfway", async () => {
  const { isFinished } = await import("../../app/js/playbackCore.js");
  // A 22-minute episode with the prompt set to 10 minutes before the end.
  const d = 22 * 60;
  assert.equal(isFinished({ time: 12 * 60 + 5, duration: d, threshold: 12 * 60 }), false);
  assert.equal(isFinished({ time: 0.95 * d, duration: d, threshold: 12 * 60 }), true);
});
