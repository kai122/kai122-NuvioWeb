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

// How far `r` lies past `from` in `dir` (negative if they overlap that way),
// or null if its centre isn't past the centre of `from`.
function gapPast(from, r, dir) {
  const f = centre(from);
  const c = centre(r);
  if (dir === "right") return c.x > f.x + 1 ? r.left - from.right : null;
  if (dir === "left") return c.x < f.x - 1 ? from.left - r.right : null;
  if (dir === "down") return c.y > f.y + 1 ? r.top - from.bottom : null;
  if (dir === "up") return c.y < f.y - 1 ? from.top - r.bottom : null;
  return null;
}

// Whether `r` overlaps `from` along the `across` axis ("x" or "y").
function inLine(from, r, across) {
  return across === "y"
    ? r.top < from.bottom && r.bottom > from.top
    : r.left < from.right && r.right > from.left;
}

// How many px two spans may miss each other by and still count as one row.
const ROW_SLACK = 4;

// The id of the best candidate to move focus to from `from` in `dir`, or null.
// Up and Down go to the nearest row first: the candidate with the smallest
// gap sets the row, and only candidates whose vertical span overlaps that
// candidate's (give or take ROW_SLACK px) stay in. So a short row (2 cards on
// the left) is never skipped for a wide banner or a long row behind it,
// however tall the cards are. Left and Right don't limit the distance: a card
// in the same row always wins, however far (as Android's focus finder does).
// A candidate marked `heading` (a row title's See all button) counts for Up
// and Down only when it's in line with `from`, so it doesn't pull focus (or
// set the row) from cards on the other side of the screen.
// Among what's left, candidates that overlap `from` across dir (same row or
// column) beat ones that don't; then the lowest score wins: gap along dir
// plus twice the centre distance across it. Ties go to the earlier candidate.
export function pickNext(from, candidates, dir) {
  if (dir !== "up" && dir !== "down" && dir !== "left" && dir !== "right") return null;
  const f = centre(from);
  const across = dir === "left" || dir === "right" ? "y" : "x";
  const past = [];
  let nearest = null;
  for (const cand of candidates || []) {
    const gap = gapPast(from, cand.rect, dir);
    if (gap === null) continue;
    if (across === "x" && cand.heading && !inLine(from, cand.rect, across)) continue;
    const g = Math.max(0, gap);
    past.push({ cand, g });
    if (nearest === null || g < nearest.g) nearest = { cand, g };
  }
  const band = across === "x" && nearest ? nearest.cand.rect : null;
  let best = null;
  let bestOverlap = false;
  let bestScore = Infinity;
  for (const { cand, g } of past) {
    const r = cand.rect;
    if (band && (r.top >= band.bottom + ROW_SLACK || r.bottom <= band.top - ROW_SLACK)) continue;
    const overlap = inLine(from, r, across);
    const score = g + 2 * Math.abs(centre(r)[across] - f[across]);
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

// The CSS zoom for a window `width` px wide. Windows 1100 px and wider are
// drawn at a 1152 px wide layout (1152 x 648 on a 16:9 TV) and scaled to
// fill the screen, so text reads from the sofa: 1.667 on a 1920 px TV
// browser, 1.111 on a 1280 px one.
export function zoomFor(width) {
  const w = Number(width) || 0;
  if (w < 1100) return 1;
  return Math.round((w / 1152) * 1000) / 1000;
}

// Whether the arrows should pass over a focusable element: it's disabled, or
// it was taken out of the tab order (tabindex="-1", like the hero's dots).
export function remoteSkips(el) {
  return el.hasAttribute("disabled") || el.getAttribute("tabindex") === "-1";
}

// The name of the method that puts `el` into full screen in this browser
// (TV browsers may only have the older webkit one), or null.
export function fullscreenMethod(el) {
  if (!el) return null;
  const names = ["requestFullscreen", "webkitRequestFullscreen", "webkitRequestFullScreen"];
  for (let i = 0; i < names.length; i += 1) {
    if (typeof el[names[i]] === "function") return names[i];
  }
  return null;
}

// Whether `doc` is showing something full screen.
export function isFullscreen(doc) {
  return !!(doc && (doc.fullscreenElement || doc.webkitFullscreenElement));
}

// A short label for a key press, for the TV start screen's info line:
// "ArrowDown (40)", or just the code when the browser gives no name.
export function describeKey(event) {
  const key = event && event.key;
  const code = event && event.keyCode;
  if (key && key !== "Unidentified") return code ? `${key} (${code})` : key;
  return code ? String(code) : "unknown";
}

// True when Nuvio runs as its own app on a Hisense VIDAA TV (a home-screen
// app, not the TV's web browser): the app runtime's user agent carries
// "VIDAA/<version>", while the browser reports itself as plain desktop Chrome.
export function isVidaaApp(ua) {
  return /VIDAA\/\d/.test(String(ua || ""));
}

// Where focus goes when a page comes back (Back, or Home rebuilt by a sync):
// the element you left if it's still there, otherwise the item nearest the
// box it had (the page is scrolled back to the same place, so the box still
// lines up). Null when nothing was saved: the page starts at its first item.
// `saved` is { el, rect }; `items` are { el, rect }.
export function restoreTarget(saved, items) {
  if (!saved || !items?.length) return null;
  if (saved.el && items.some((item) => item.el === saved.el)) return saved.el;
  if (!saved.rect) return null;
  const s = centre(saved.rect);
  // The same title (its link) again, nearest first if it shows twice; else
  // whatever is nearest the place you were.
  const same = saved.key ? items.filter((item) => item.key === saved.key) : [];
  let best = null;
  let bestDistance = Infinity;
  for (const item of same.length ? same : items) {
    const c = centre(item.rect);
    const d = (c.x - s.x) ** 2 + (c.y - s.y) ** 2;
    if (d < bestDistance) {
      best = item.el;
      bestDistance = d;
    }
  }
  return best;
}

// Whether a rebuilt page has the rows back that `saved` was on: true once the
// same title shows again, or when there's no title to look for.
export function restoreReady(saved, items) {
  // Still on the page (Back to a kept page): no need to wait for anything.
  if (!saved?.key || (saved.el && saved.el.isConnected)) return true;
  return (items || []).some((item) => item.key === saved.key);
}

// What an arrow does in the player on the TV: "move" focus between the
// controls, "enter" the controls (or a panel / the error box), or seek
// "back" / "forward" 10 s. While Skip Intro (or Skip Recap...) has the focus,
// Left and Right still seek, so taking the focus for OK costs nothing.
export function playerArrow({ action, focused, onSkip, onBar, panelOpen, errorShown }) {
  const sideways = action === "left" || action === "right";
  if (focused && (onSkip || onBar) && sideways && !panelOpen && !errorShown)
    return action === "left" ? "back" : "forward";
  if (focused) return "move";
  if (panelOpen || errorShown || action === "up") return "enter";
  if (sideways) return action === "left" ? "back" : "forward";
  return "none";
}

// After the player's toolbar is redrawn, the button to focus again: the one
// with the same name, or the first if it went away. Null if none had focus.
export function toolToRefocus(name, names) {
  if (!name || !names?.length) return null;
  return names.includes(name) ? name : names[0];
}

// Fast seeking with the remote. Each tap moves 10 s; holding the button
// moves 10 s steps at first, then 30 s after a second, then 1 min.
export function scrubStep(heldMs) {
  if (heldMs >= 2500) return 60;
  if (heldMs >= 1000) return 30;
  return 10;
}
// While held, at most one step this often (remotes repeat fast).
export const SCRUB_REPEAT_MS = 150;

// Where a scrub lands: inside the video, a couple of seconds short of the
// end (so a scrub never ends the episode by itself).
export function scrubTarget(from, dir, heldMs, duration) {
  if (!Number.isFinite(duration) || duration <= 0) return from;
  const to = from + dir * scrubStep(heldMs);
  return Math.max(0, Math.min(duration - 2, to));
}

// When the Next Episode card shows. On the TV only at real end credits (in
// the last quarter) or in the last 20 seconds, so it never cuts the ending
// short; elsewhere the viewer's own setting.
export const TV_END_S = 20;
export function nextPromptAt({ duration, threshold, creditsStart, tv }) {
  if (!Number.isFinite(duration) || duration <= 0) return Infinity;
  if (!tv) return threshold;
  const lastBit = Math.max(0, duration - TV_END_S);
  const credits =
    Number.isFinite(creditsStart) && creditsStart >= duration * 0.75 ? creditsStart : Infinity;
  return Math.min(credits, lastBit);
}
