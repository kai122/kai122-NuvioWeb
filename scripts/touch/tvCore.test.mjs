// Tests for the TV-mode helpers in app/js/tvCore.js: spotting a TV
// browser, mapping remote keys and picking the next card to focus.
import test from "node:test";
import assert from "node:assert/strict";
import {
  isTvMode,
  isTvUserAgent,
  keyAction,
  pickNext,
  remoteSkips,
  zoomFor,
  fullscreenMethod,
  isFullscreen,
  describeKey,
  isVidaaApp
} from "../../app/js/tvCore.js";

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

test("zoomFor draws TV screens at a 1152 px wide layout, so text is bigger", () => {
  assert.equal(zoomFor(1920), 1.667);
  assert.equal(zoomFor(1280), 1.111);
  assert.equal(zoomFor(3840), 3.333);
  assert.equal(zoomFor(2560), 2.222);
  assert.equal(zoomFor(1152), 1);
});

test("zoomFor leaves windows narrower than 1100 px alone", () => {
  assert.equal(zoomFor(1099), 1);
  assert.equal(zoomFor(800), 1);
  assert.equal(zoomFor(0), 1);
});

test("zoomFor rounds to 3 decimals", () => {
  assert.equal(zoomFor(1600), 1.389);
  assert.equal(zoomFor(1366), 1.186);
});

// Home at the app's real sizes (1280 px wide, 20 px margins, rows 78 px
// apart): a 600 px hero, Continue Watching with 2 cards of 248 x 139, a row
// of 10 labelled posters 126 x 228, a short row of 3 collection tiles
// 206 x 116 (16:9), and another poster row.
function realHome() {
  const cards = [{ id: "hero", rect: { left: 0, top: 0, right: 1280, bottom: 600 } }];
  const row = (prefix, count, top, width, height) => {
    for (let c = 0; c < count; c += 1) {
      const left = 20 + c * (width + 10);
      cards.push({
        id: `${prefix}${c}`,
        rect: { left, top, right: left + width, bottom: top + height }
      });
    }
    return top + height + 78;
  };
  let top = row("cw", 2, 678, 248, 139);
  top = row("p", 10, top, 126, 228);
  top = row("tile", 3, top, 206, 116);
  row("q", 10, top, 126, 228);
  return cards;
}

test("pickNext goes up from far right of a poster row to Continue Watching, not the hero", () => {
  const cards = realHome();
  assert.equal(pickNext(rectOf(cards, "p8"), cards, "up"), "cw1");
  assert.equal(pickNext(rectOf(cards, "p9"), cards, "up"), "cw1");
  assert.equal(pickNext(rectOf(cards, "p0"), cards, "up"), "cw0");
});

test("pickNext goes between the hero, Continue Watching and the first row", () => {
  const cards = realHome();
  assert.equal(pickNext(rectOf(cards, "cw0"), cards, "up"), "hero");
  assert.equal(pickNext(rectOf(cards, "cw1"), cards, "up"), "hero");
  // The Continue Watching card nearest the hero's middle.
  assert.equal(pickNext(rectOf(cards, "hero"), cards, "down"), "cw1");
  assert.equal(pickNext(rectOf(cards, "cw1"), cards, "down"), "p2");
  assert.equal(pickNext(rectOf(cards, "cw0"), cards, "down"), "p0");
});

test("pickNext goes down to a short row of 16:9 tiles instead of skipping it", () => {
  const cards = realHome();
  assert.equal(pickNext(rectOf(cards, "p9"), cards, "down"), "tile2");
  assert.equal(pickNext(rectOf(cards, "p0"), cards, "down"), "tile0");
  assert.equal(pickNext(rectOf(cards, "q9"), cards, "up"), "tile2");
  assert.equal(pickNext(rectOf(cards, "tile2"), cards, "up"), "p3");
  assert.equal(pickNext(rectOf(cards, "tile2"), cards, "down"), "q3");
});

test("pickNext only goes to a row's See all button from a card under it", () => {
  // The poster row's See all button, right of its title, 14 px above the row.
  const more = {
    id: "more",
    heading: true,
    rect: { left: 1230, top: 851, right: 1260, bottom: 881 }
  };
  const cards = realHome().concat(more);
  assert.equal(pickNext(rectOf(cards, "p0"), cards, "up"), "cw0");
  assert.equal(pickNext(rectOf(cards, "p5"), cards, "up"), "cw1");
  assert.equal(pickNext(rectOf(cards, "p9"), cards, "up"), "more");
  assert.equal(pickNext(more.rect, cards, "up"), "cw1");
  assert.equal(pickNext(more.rect, cards, "down"), "p9");
});

// A stand-in for an element: only the attributes remoteSkips reads.
function fakeEl(attrs) {
  return {
    hasAttribute: (name) => Object.prototype.hasOwnProperty.call(attrs, name),
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null)
  };
}

test("remoteSkips skips disabled buttons and ones taken out of the tab order", () => {
  // The hero's dots are buttons with tabindex="-1": the arrows must not land on them.
  assert.equal(remoteSkips(fakeEl({ tabindex: "-1" })), true);
  assert.equal(remoteSkips(fakeEl({ disabled: "" })), true);
  assert.equal(remoteSkips(fakeEl({})), false);
  assert.equal(remoteSkips(fakeEl({ tabindex: "0" })), false);
});

test("fullscreenMethod prefers the standard method and falls back to webkit", () => {
  const fn = () => {};
  assert.equal(
    fullscreenMethod({ requestFullscreen: fn, webkitRequestFullscreen: fn }),
    "requestFullscreen"
  );
  assert.equal(fullscreenMethod({ webkitRequestFullscreen: fn }), "webkitRequestFullscreen");
  assert.equal(fullscreenMethod({ webkitRequestFullScreen: fn }), "webkitRequestFullScreen");
  assert.equal(fullscreenMethod({}), null);
  assert.equal(fullscreenMethod(null), null);
});

test("isFullscreen reads the standard and webkit properties", () => {
  assert.equal(isFullscreen({ fullscreenElement: {} }), true);
  assert.equal(isFullscreen({ webkitFullscreenElement: {} }), true);
  assert.equal(isFullscreen({ fullscreenElement: null }), false);
  assert.equal(isFullscreen(null), false);
});

test("describeKey names the key and its code", () => {
  assert.equal(describeKey({ key: "ArrowDown", keyCode: 40 }), "ArrowDown (40)");
  assert.equal(describeKey({ key: "Unidentified", keyCode: 427 }), "427");
  assert.equal(describeKey({ keyCode: 13 }), "13");
  assert.equal(describeKey({}), "unknown");
});

test("isVidaaApp is true only in the VIDAA app runtime", () => {
  assert.equal(isVidaaApp(VIDAA), true);
  assert.equal(
    isVidaaApp(
      "Mozilla/5.0 (X11; Linux armv7l) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/111.0.0.0 Safari/537.36"
    ),
    false
  );
  assert.equal(isVidaaApp(IPAD), false);
  assert.equal(isVidaaApp(""), false);
});
