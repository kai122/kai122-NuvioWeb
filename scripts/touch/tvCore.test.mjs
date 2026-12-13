// Tests for the TV-mode helpers in app/js/tvCore.js: spotting a TV
// browser, mapping remote keys and picking the next card to focus.
import test from "node:test";
import assert from "node:assert/strict";
import { isTvMode, isTvUserAgent, keyAction, pickNext, zoomFor } from "../../app/js/tvCore.js";

const VIDAA =
  "Mozilla/5.0 (Linux; VIDAA/7.0(Hisense;SmartTV;65U7N;MT9618/V0000.07.00A.N0101;FHD)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Safari/537.36 Odin/120.6099.4.10";
const IPAD =
  "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const DESKTOP =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

test("isTvUserAgent spots the Hisense VIDAA browser", () => {
  assert.equal(isTvUserAgent(VIDAA), true);
});

test("isTvUserAgent is false for the iPad and desktop Chrome", () => {
  assert.equal(isTvUserAgent(IPAD), false);
  assert.equal(isTvUserAgent(DESKTOP), false);
});

test("isTvMode is false where there is no document", () => {
  assert.equal(isTvMode(), false);
});

test("keyAction maps remote keys by keyCode and key name", () => {
  assert.equal(keyAction({ keyCode: 8 }), "back");
  assert.equal(keyAction({ keyCode: 463 }), "playpause");
  assert.equal(keyAction({ keyCode: 417 }), "ff");
  assert.equal(keyAction({ keyCode: 412 }), "rw");
  assert.equal(keyAction({ keyCode: 461 }), "back");
  assert.equal(keyAction({ keyCode: 10009 }), "back");
  assert.equal(keyAction({ key: "ArrowUp" }), "up");
  assert.equal(keyAction({ keyCode: 39 }), "right");
  assert.equal(keyAction({ key: "Enter" }), "ok");
  assert.equal(keyAction({ key: "MediaPlay" }), "play");
  assert.equal(keyAction({ keyCode: 19 }), "pause");
  assert.equal(keyAction({ keyCode: 413 }), "stop");
});

test("keyAction gives null for an unknown key", () => {
  assert.equal(keyAction({ key: "a", keyCode: 65 }), null);
  assert.equal(keyAction({}), null);
});

test("keyAction leaves text editing keys to the text box while typing", () => {
  assert.equal(keyAction({ key: "Backspace" }, { typing: true }), null);
  assert.equal(keyAction({ keyCode: 8 }, { typing: true }), null);
  assert.equal(keyAction({ key: "ArrowLeft" }, { typing: true }), null);
  assert.equal(keyAction({ keyCode: 39 }, { typing: true }), null);
  assert.equal(keyAction({ key: "Enter" }, { typing: true }), null);
  assert.equal(keyAction({ key: "ArrowUp" }, { typing: true }), "up");
  assert.equal(keyAction({ keyCode: 40 }, { typing: true }), "down");
  assert.equal(keyAction({ key: "Escape" }, { typing: true }), "back");
});

// A 3 x 2 grid of 100 x 150 cards with 20 px gaps, ids "r0c0" to "r1c2".
function grid() {
  const cards = [];
  for (let r = 0; r < 2; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      const left = c * 120;
      const top = r * 170;
      cards.push({ id: `r${r}c${c}`, rect: { left, top, right: left + 100, bottom: top + 150 } });
    }
  }
  return cards;
}
const rectOf = (cards, id) => cards.find((c) => c.id === id).rect;

test("pickNext moves to the right neighbour and the card below", () => {
  const cards = grid();
  assert.equal(pickNext(rectOf(cards, "r0c0"), cards, "right"), "r0c1");
  assert.equal(pickNext(rectOf(cards, "r0c1"), cards, "right"), "r0c2");
  assert.equal(pickNext(rectOf(cards, "r0c0"), cards, "down"), "r1c0");
  assert.equal(pickNext(rectOf(cards, "r0c2"), cards, "down"), "r1c2");
});

test("pickNext gives null with nothing past the card", () => {
  const cards = grid();
  assert.equal(pickNext(rectOf(cards, "r0c0"), cards, "left"), null);
  assert.equal(pickNext(rectOf(cards, "r1c0"), cards, "left"), null);
  assert.equal(pickNext(rectOf(cards, "r1c1"), cards, "down"), null);
});

test("pickNext goes up to a wide banner from any card in the top row", () => {
  const cards = grid().map((c) => ({
    ...c,
    rect: { ...c.rect, top: c.rect.top + 240, bottom: c.rect.bottom + 240 }
  }));
  const banner = { id: "hero", rect: { left: 0, top: 0, right: 340, bottom: 220 } };
  const all = [banner, ...cards];
  for (const id of ["r0c0", "r0c1", "r0c2"]) {
    assert.equal(pickNext(rectOf(cards, id), all, "up"), "hero");
  }
});

// A long row, a short row of 2 cards on the left (Continue Watching), and
// another long row.
function shortRowBetween() {
  const cards = [];
  for (let c = 0; c < 8; c += 1) {
    const left = c * 120;
    cards.push({ id: `top${c}`, rect: { left, top: 0, right: left + 100, bottom: 150 } });
    cards.push({ id: `bottom${c}`, rect: { left, top: 400, right: left + 100, bottom: 550 } });
  }
  for (let c = 0; c < 2; c += 1) {
    const left = c * 120;
    cards.push({ id: `short${c}`, rect: { left, top: 200, right: left + 100, bottom: 350 } });
  }
  return cards;
}

test("pickNext goes down to a short row instead of skipping it", () => {
  const cards = shortRowBetween();
  assert.equal(pickNext(rectOf(cards, "top7"), cards, "down"), "short1");
  assert.equal(pickNext(rectOf(cards, "top0"), cards, "down"), "short0");
});

test("pickNext goes up to a short row instead of skipping it", () => {
  const cards = shortRowBetween();
  assert.equal(pickNext(rectOf(cards, "bottom7"), cards, "up"), "short1");
  assert.equal(pickNext(rectOf(cards, "bottom1"), cards, "up"), "short1");
});

test("pickNext goes up to a short row, not over it to a wide banner", () => {
  const cards = shortRowBetween()
    .filter((c) => !c.id.startsWith("top"))
    .concat({ id: "hero", rect: { left: 0, top: -300, right: 960, bottom: 150 } });
  assert.equal(pickNext(rectOf(cards, "bottom7"), cards, "up"), "short1");
  assert.equal(pickNext(rectOf(cards, "short1"), cards, "up"), "hero");
});

test("pickNext prefers a card in the same row over a nearer one a row down", () => {
  const from = { left: 0, top: 0, right: 100, bottom: 150 };
  const sameRow = { id: "same", rect: { left: 400, top: 0, right: 500, bottom: 150 } };
  const rowDown = { id: "down", rect: { left: 140, top: 170, right: 240, bottom: 320 } };
  assert.equal(pickNext(from, [rowDown, sameRow], "right"), "same");
  // Even when the same-row card is far enough to lose on score alone.
  const farSameRow = { id: "far", rect: { left: 1000, top: 0, right: 1100, bottom: 150 } };
  const nearDown = { id: "near", rect: { left: 101, top: 151, right: 201, bottom: 301 } };
  assert.equal(pickNext(from, [nearDown, farSameRow], "right"), "far");
});

test("pickNext gives ties to the earlier candidate", () => {
  const from = { left: 100, top: 100, right: 200, bottom: 200 };
  const a = { id: "a", rect: { left: 250, top: 0, right: 350, bottom: 100 } };
  const b = { id: "b", rect: { left: 250, top: 200, right: 350, bottom: 300 } };
  assert.equal(pickNext(from, [a, b], "right"), "a");
  assert.equal(pickNext(from, [b, a], "right"), "b");
});

test("zoomFor draws big screens at an iPad-like 1280 px width", () => {
  assert.equal(zoomFor(1920), 1.5);
  assert.equal(zoomFor(3840), 3);
  assert.equal(zoomFor(2560), 2);
});

test("zoomFor leaves 1280 px and smaller screens alone", () => {
  assert.equal(zoomFor(1280), 1);
  assert.equal(zoomFor(1366), 1);
  assert.equal(zoomFor(800), 1);
});

test("zoomFor rounds to 3 decimals", () => {
  assert.equal(zoomFor(1600), 1.25);
  assert.equal(zoomFor(1500), 1.172);
});
