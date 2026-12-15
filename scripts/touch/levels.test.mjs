// Tests for app/js/levelsCore.js: swiping up and down in the player to change
// brightness (left half) and volume (right half).
import test from "node:test";
import assert from "node:assert/strict";
import {
  isLevelSwipe,
  levelSide,
  inEdgeZone,
  levelAfterSwipe,
  dimOpacity,
  levelPercent,
  canRouteAudio,
  MIN_BRIGHTNESS
} from "../../app/js/levelsCore.js";

test("isLevelSwipe needs a clear up or down move", () => {
  assert.equal(isLevelSwipe(0, 10), false); // too short: still a tap
  assert.equal(isLevelSwipe(0, -40), true);
  assert.equal(isLevelSwipe(5, 40), true);
  assert.equal(isLevelSwipe(40, 40), false); // diagonal: left alone
  assert.equal(isLevelSwipe(80, 10), false); // sideways is seeking
});

test("levelSide: left half is brightness, right half is volume", () => {
  assert.equal(levelSide(100, 0, 1000), "brightness");
  assert.equal(levelSide(499, 0, 1000), "brightness");
  assert.equal(levelSide(500, 0, 1000), "volume");
  assert.equal(levelSide(950, 0, 1000), "volume");
  assert.equal(levelSide(600, 200, 1000), "brightness"); // player not at the page's left
});

test("inEdgeZone leaves the top and bottom edges to iPadOS", () => {
  assert.equal(inEdgeZone(10, 0, 800), true);
  assert.equal(inEdgeZone(790, 0, 800), true);
  assert.equal(inEdgeZone(400, 0, 800), false);
});

test("levelAfterSwipe: up raises, down lowers, kept between the limits", () => {
  const h = 1000; // a 600 px swipe is the full range
  assert.equal(levelAfterSwipe(0.5, -300, h), 1);
  assert.equal(levelAfterSwipe(0.5, 300, h), 0);
  assert.ok(Math.abs(levelAfterSwipe(0.5, -60, h) - 0.6) < 1e-9);
  assert.equal(levelAfterSwipe(1, -500, h), 1);
  assert.equal(levelAfterSwipe(0.3, 900, h, MIN_BRIGHTNESS), MIN_BRIGHTNESS);
  assert.equal(levelAfterSwipe(0.4, 50, 0), 0.4); // no size yet: unchanged
});

test("dimOpacity never goes fully black", () => {
  assert.equal(dimOpacity(1), 0);
  assert.equal(dimOpacity(0.5), 0.5);
  assert.equal(dimOpacity(0), 1 - MIN_BRIGHTNESS);
});

test("levelPercent rounds to a whole percent", () => {
  assert.equal(levelPercent(0.456), "46%");
  assert.equal(levelPercent(1.2), "100%");
  assert.equal(levelPercent(-1), "0%");
});

test("canRouteAudio only for videos the app may read the sound of", () => {
  const origin = "https://kai122.github.io";
  assert.equal(canRouteAudio("blob:https://kai122.github.io/1234", origin), true); // downloads, MKVs
  assert.equal(canRouteAudio("https://kai122.github.io/x.mp4", origin), true);
  assert.equal(canRouteAudio("https://cdn.example.com/x.mp4", origin), false); // would go silent
  assert.equal(canRouteAudio("", origin), false);
  assert.equal(canRouteAudio("not a link", origin), false);
});
