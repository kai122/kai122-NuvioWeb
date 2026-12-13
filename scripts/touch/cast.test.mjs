// Tests for Play on TV in the app (app/js/castCore.js): what the iPad sends,
// which videos can be sent, what the TV plays, and the profile number the
// sync worker knows a profile by. The worker side is in castWorker.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  castPayload,
  canCast,
  castPlayback,
  profileIndex,
  SYNC_BASE
} from "../../app/js/castCore.js";
import { cleanCast } from "../../relay/sync-worker.js";

const secretUrl = "https://debrid.example/dl/SECRETKEY123/show.mkv";

function playback(extra = {}) {
  return {
    url: secretUrl,
    name: "Show One",
    type: "series",
    metaId: "tt1",
    videoId: "tt1:1:2",
    season: 1,
    episode: 2,
    episodeTitle: "Two",
    poster: "https://img.example/1.jpg",
    background: "https://img.example/bg.jpg",
    streamTitle: "1080p",
    addonName: "Torrentio",
    bingeGroup: "tio-1080",
    profileId: "nuvio-1",
    stream: { url: secretUrl, behaviorHints: { filename: "show.mkv", bingeGroup: "tio-1080" } },
    ...extra
  };
}

// --- castPayload -------------------------------------------------------------------

test("castPayload keeps the fields the worker takes and drops the rest", () => {
  const out = castPayload(playback({ secret: "nope" }), { startAt: 125.5 });
  assert.deepEqual(out, {
    startAt: 125.5,
    playback: {
      url: secretUrl,
      name: "Show One",
      type: "series",
      id: "tt1",
      videoId: "tt1:1:2",
      season: 1,
      episode: 2,
      poster: "https://img.example/1.jpg",
      streamTitle: "1080p",
      addonName: "Torrentio",
      bingeGroup: "tio-1080",
      filename: "show.mkv"
    }
  });
  assert.equal("stream" in out.playback, false);
  assert.equal("profileId" in out.playback, false);
  assert.equal("secret" in out.playback, false);
});

test("castPayload leaves out fields that aren't there and starts at 0 by default", () => {
  const out = castPayload({ url: "https://a/b.mp4", name: "Film" });
  assert.deepEqual(out, { startAt: 0, playback: { url: "https://a/b.mp4", name: "Film" } });
});

test("castPayload sends seasons and episodes as numbers", () => {
  const out = castPayload(playback({ season: "0", episode: "3" }));
  assert.equal(out.playback.season, 0);
  assert.equal(out.playback.episode, 3);
});

test("castPayload never sends a negative or broken start time", () => {
  assert.equal(castPayload(playback(), { startAt: -4 }).startAt, 0);
  assert.equal(castPayload(playback(), { startAt: NaN }).startAt, 0);
});

test("what castPayload sends passes the worker's own check unchanged", () => {
  const out = castPayload(playback(), { startAt: 60 });
  const { item, error } = cleanCast({
    profile: 1,
    device: "nuvio-touch-ipad000000000000",
    name: "iPad",
    ...out
  });
  assert.equal(error, undefined);
  assert.deepEqual(item.playback, out.playback);
  assert.equal(item.startAt, 60);
});

// --- canCast -----------------------------------------------------------------------

test("canCast is false for a downloaded video", () => {
  assert.equal(canCast({ offlineId: "x", url: "https://a" }), false);
});

test("canCast is false without a web link", () => {
  assert.equal(canCast({ url: "blob:https://app/123" }), false);
  assert.equal(canCast({ url: "" }), false);
  assert.equal(canCast(null), false);
});

test("canCast is true for a web link", () => {
  assert.equal(canCast({ url: "https://a/b.mkv" }), true);
  assert.equal(canCast({ url: "http://a/b.mp4" }), true);
});

// --- castPlayback ------------------------------------------------------------------

test("castPlayback gives the TV's player the item with its start time and meta id", () => {
  const sent = castPayload(playback(), { startAt: 90 });
  const got = castPlayback({ id: "1-abc", startAt: 90, playback: sent.playback });
  assert.equal(got.url, secretUrl);
  assert.equal(got.metaId, "tt1");
  assert.equal(got.videoId, "tt1:1:2");
  assert.equal(got.startAt, 90);
});

test("castPlayback is null for an item without a web link", () => {
  assert.equal(castPlayback(null), null);
  assert.equal(castPlayback({ startAt: 0, playback: { url: "javascript:alert(1)" } }), null);
});

// --- profileIndex ------------------------------------------------------------------

test("profileIndex gives the number of a Nuvio account profile", () => {
  assert.equal(profileIndex("nuvio-2"), 2);
  assert.equal(profileIndex("nuvio-12"), 12);
});

test("profileIndex is 0 for profiles kept only on this device", () => {
  assert.equal(profileIndex("local-abc123"), 0);
  assert.equal(profileIndex("nuvio-x"), 0);
  assert.equal(profileIndex(""), 0);
  assert.equal(profileIndex(undefined), 0);
});

test("profileIndex uses the same prefix as the Nuvio account", () => {
  const account = readFileSync(
    new URL("../../app/js/services/nuvioAccount.js", import.meta.url),
    "utf8"
  );
  assert.match(account, /export const CLOUD_PREFIX = "nuvio-";/);
});

test("companion sync uses castCore's profileIndex and the shared worker address", () => {
  const sync = readFileSync(
    new URL("../../app/js/services/companionSync.js", import.meta.url),
    "utf8"
  );
  assert.match(sync, /import \{[^}]*profileIndex[^}]*\} from "\.\.\/castCore\.js"/);
  assert.doesNotMatch(sync, /const indexOf/);
  assert.equal(SYNC_BASE, "https://nuvio-sync.nuvio-ff2c9472.workers.dev");
});
