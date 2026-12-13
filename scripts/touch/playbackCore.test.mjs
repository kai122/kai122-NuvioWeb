// Tests for app/js/playbackCore.js: how a source plays (the browser's own
// player, hls.js or the MKV repackager) and which sources a TV avoids.
import test from "node:test";
import assert from "node:assert/strict";
import { looksHls, playMethod, tvPenalty } from "../../app/js/playbackCore.js";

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
