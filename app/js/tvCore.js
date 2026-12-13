// Pure helpers for TV mode (tested in Node, see scripts/touch/tvCore.test.mjs).
// Keep this file free of newer syntax: it runs in the TV's Chrome 100.

// The one TV-mode check every module uses. tv.js sets the "tv" class.
export function isTvMode() {
  return typeof document !== "undefined" && document.documentElement.classList.contains("tv");
}

const TV_UA = /VIDAA|Hisense|SmartTV|SMART-TV|Tizen|Web0S|webOS|HbbTV|Odin\//i;
const NOT_TV_UA = /iPad|iPhone|Android(?!.*TV)/;

// True for a TV browser's user agent, false for phones and tablets.
export function isTvUserAgent(ua) {
  const s = String(ua || "");
  return TV_UA.test(s) && !NOT_TV_UA.test(s);
}

const BY_KEY = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Enter: "ok",
  Backspace: "back",
  Escape: "back",
  GoBack: "back",
  BrowserBack: "back",
  MediaPlayPause: "playpause",
  MediaPlay: "play",
  MediaPause: "pause",
  MediaStop: "stop",
  MediaFastForward: "ff",
  MediaRewind: "rw"
};

const BY_CODE = {
  38: "up",
  40: "down",
  37: "left",
  39: "right",
  13: "ok",
  8: "back",
  27: "back",
  461: "back",
  10009: "back",
  179: "playpause",
  463: "playpause",
  415: "play",
  19: "pause",
  413: "stop",
  417: "ff",
  412: "rw"
};

// What a remote or keyboard key means, or null. While typing in a text box,
// Backspace, Left, Right and Enter belong to the text box.
export function keyAction(event, { typing = false } = {}) {
  const key = event && event.key;
  const code = event && event.keyCode;
  let action = null;
  if (key && Object.prototype.hasOwnProperty.call(BY_KEY, key)) action = BY_KEY[key];
  else if (code && Object.prototype.hasOwnProperty.call(BY_CODE, code)) action = BY_CODE[code];
  if (!action || !typing) return action;
  if (key === "Backspace" || code === 8) return null;
  if (action === "left" || action === "right" || action === "ok") return null;
  return action;
}

function centre(r) {
  return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
}

// The id of the best candidate to move focus to from `from` in `dir`, or null.
// Score: gap along dir plus twice the centre distance across it. Candidates
// that overlap `from` across dir (same row or column) beat ones that don't.
export function pickNext(from, candidates, dir) {
  const f = centre(from);
  const across = dir === "left" || dir === "right" ? "y" : "x";
  let best = null;
  let bestOverlap = false;
  let bestScore = Infinity;
  for (const cand of candidates || []) {
    const r = cand.rect;
    const c = centre(r);
    let past;
    let gap;
    if (dir === "right") {
      past = c.x > f.x + 1;
      gap = r.left - from.right;
    } else if (dir === "left") {
      past = c.x < f.x - 1;
      gap = from.left - r.right;
    } else if (dir === "down") {
      past = c.y > f.y + 1;
      gap = r.top - from.bottom;
    } else if (dir === "up") {
      past = c.y < f.y - 1;
      gap = from.top - r.bottom;
    } else {
      return null;
    }
    if (!past) continue;
    const overlap =
      across === "y"
        ? r.top < from.bottom && r.bottom > from.top
        : r.left < from.right && r.right > from.left;
    const score = Math.max(0, gap) + 2 * Math.abs(c[across] - f[across]);
    const better =
      best === null || (overlap && !bestOverlap) || (overlap === bestOverlap && score < bestScore);
    if (better) {
      best = cand;
      bestOverlap = overlap;
      bestScore = score;
    }
  }
  return best ? best.id : null;
}

// The CSS zoom for a window `width` px wide. Screens 1400 px and wider are
// drawn at an iPad-like 1280 px width and scaled up to fill the TV.
export function zoomFor(width) {
  const w = Number(width) || 0;
  if (w < 1400) return 1;
  return Math.round((w / 1280) * 1000) / 1000;
}
