// Tests for the MKV repackager's audio choice (run with: node --test scripts/touch).
import test from "node:test";
import assert from "node:assert/strict";

globalThis.window ||= {};
const { chooseAudio, iso6392 } = await import("../../app/js/remux.js");

const track = (language, extra = {}) => ({
  language,
  playable: true,
  track: { disposition: { default: !!extra.default } },
  ...extra
});

test("preferred language matches two- and three-letter codes", () => {
  const handle = { audio: [track("eng", { default: true }), track("jpn")] };
  assert.equal(chooseAudio(handle, "ja").language, "jpn");
  assert.equal(chooseAudio(handle, "jpn").language, "jpn");
  assert.equal(chooseAudio(handle, "ja-JP").language, "jpn");
});

test("falls back to the default, then the first playable track", () => {
  const handle = { audio: [track("fre"), track("eng", { default: true })] };
  assert.equal(chooseAudio(handle, "ko").language, "eng");
  assert.equal(chooseAudio({ audio: [track("ger"), track("ita")] }).language, "ger");
  assert.equal(iso6392("fre"), "fra");
});
