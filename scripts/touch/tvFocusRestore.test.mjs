// Tests for the TV's focus helpers that keep the remote's place: which
// element to focus when a page comes back, what the player's arrows do
// while an on-screen button has the focus, and which toolbar button to
// focus again after the toolbar is redrawn.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  restoreTarget,
  restoreReady,
  playerArrow,
  toolToRefocus,
  pickNext
} from "../../app/js/tvCore.js";

const box = (left, top, width, height) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height
});

test("restoreTarget keeps the element you left when it's still on the page", () => {
  const a = { name: "a" };
  const b = { name: "b" };
  const items = [
    { el: a, rect: box(0, 0, 100, 100) },
    { el: b, rect: box(0, 400, 100, 100) }
  ];
  assert.equal(restoreTarget({ el: b, rect: box(0, 400, 100, 100) }, items), b);
});

test("restoreTarget picks the card nearest where you were when the page was rebuilt", () => {
  const hero = { name: "hero" };
  const cw2 = { name: "cw2" };
  const items = [
    { el: hero, rect: box(0, 0, 1000, 300) },
    { el: { name: "cw1" }, rect: box(0, 400, 200, 120) },
    { el: cw2, rect: box(220, 400, 200, 120) }
  ];
  const gone = { name: "old cw2" };
  assert.equal(restoreTarget({ el: gone, rect: box(220, 402, 200, 120) }, items), cw2);
});

test("restoreTarget finds the same title again after a rebuild, even if it moved", () => {
  const moved = { name: "show A, now second" };
  const items = [
    { el: { name: "show B" }, rect: box(0, 400, 200, 120), key: "#/detail/series/tt2" },
    { el: moved, rect: box(220, 400, 200, 120), key: "#/detail/series/tt1" }
  ];
  const saved = { el: null, rect: box(0, 400, 200, 120), key: "#/detail/series/tt1" };
  assert.equal(restoreTarget(saved, items), moved);
});

test("restoreTarget picks the nearest copy when a title shows in two rows", () => {
  const inPicked = { name: "picked copy" };
  const items = [
    { el: { name: "continue copy" }, rect: box(0, 400, 200, 120), key: "#/detail/movie/tt9" },
    { el: inPicked, rect: box(0, 700, 200, 120), key: "#/detail/movie/tt9" }
  ];
  const saved = { el: null, rect: box(10, 690, 200, 120), key: "#/detail/movie/tt9" };
  assert.equal(restoreTarget(saved, items), inPicked);
});

test("restoreReady waits for the rows until the same title is back", () => {
  const saved = { el: null, rect: box(0, 400, 200, 120), key: "#/detail/movie/tt9" };
  assert.equal(restoreReady(saved, [{ el: {}, rect: box(0, 0, 1000, 300), key: null }]), false);
  assert.equal(
    restoreReady(saved, [{ el: {}, rect: box(0, 400, 200, 120), key: "#/detail/movie/tt9" }]),
    true
  );
  assert.equal(restoreReady({ el: null, rect: box(0, 0, 1, 1) }, []), true);
  assert.equal(restoreReady(null, []), true);
});

test("restoreTarget gives null with nothing saved, so the page starts at its first item", () => {
  assert.equal(restoreTarget(null, [{ el: {}, rect: box(0, 0, 1, 1) }]), null);
  assert.equal(restoreTarget({ el: {} }, [{ el: {}, rect: box(0, 0, 1, 1) }]), null);
});

test("playerArrow: Left and Right seek while Skip Intro has the focus", () => {
  const skip = {
    action: "right",
    focused: true,
    onSkip: true,
    panelOpen: false,
    errorShown: false
  };
  assert.equal(playerArrow(skip), "forward");
  assert.equal(playerArrow({ ...skip, action: "left" }), "back");
  // Up still goes into the controls.
  assert.equal(playerArrow({ ...skip, action: "up" }), "move");
});

test("playerArrow: a focused control moves, nothing focused seeks or enters", () => {
  const base = { focused: true, onSkip: false, panelOpen: false, errorShown: false };
  assert.equal(playerArrow({ ...base, action: "left" }), "move");
  const none = { ...base, focused: false };
  assert.equal(playerArrow({ ...none, action: "left" }), "back");
  assert.equal(playerArrow({ ...none, action: "right" }), "forward");
  assert.equal(playerArrow({ ...none, action: "up" }), "enter");
  assert.equal(playerArrow({ ...none, action: "right", panelOpen: true }), "enter");
  assert.equal(playerArrow({ ...none, action: "right", errorShown: true }), "enter");
});

test("toolToRefocus keeps the same button after the toolbar redraws", () => {
  assert.equal(toolToRefocus("aspect", ["speed", "aspect", "cc", "more"]), "aspect");
  assert.equal(toolToRefocus("more", ["speed", "aspect", "info", "more"]), "more");
  // The button went away (no more audio tracks): the first one.
  assert.equal(toolToRefocus("audio", ["speed", "aspect", "more"]), "speed");
  assert.equal(toolToRefocus(null, ["speed"]), null);
});

test("the Continue here bar is chrome on the TV, so Down goes to the next row first", () => {
  // A card near the bottom and the banner fixed below it: as ordinary page
  // content the banner would win Down over the next row.
  const card = box(44, 428, 300, 180);
  const banner = { id: 0, rect: box(316, 548, 520, 64) };
  const nextRow = { id: 1, rect: box(44, 640, 300, 180) };
  assert.equal(pickNext(card, [banner, nextRow], "down"), 0);
  const src = readFileSync(new URL("../../app/js/tv.js", import.meta.url), "utf8");
  const chrome = src.match(/const CHROME =\s*"([^"]+)"/);
  assert.ok(chrome && chrome[1].includes(".handoff-bar"));
});

test("Home's hold-the-hero key listener runs in the capture phase (tv.js stops the bubble)", () => {
  const src = readFileSync(new URL("../../app/js/screens/home.js", import.meta.url), "utf8");
  assert.match(src, /addEventListener\("keydown", onKey, \{ capture: true, passive: true \}\)/);
  assert.match(src, /removeEventListener\("keydown", onKey, \{ capture: true \}\)/);
});
