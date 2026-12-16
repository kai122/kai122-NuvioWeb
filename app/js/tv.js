// TV mode: the same app driven by a TV remote (Hisense VIDAA and other TV
// browsers). The arrows move focus to the nearest button in that direction,
// OK presses it and Back closes a sheet or goes back a page. Big screens get
// the iPad layout scaled up (CSS zoom), so it looks like the iPad app filling
// the TV.
//
// Nothing here runs unless TV mode is on. Keep this file free of syntax
// newer than Chrome 100. It must not import viewport.js (viewport.js imports
// this file).
import {
  isFullscreen,
  isTvMode,
  isVidaaApp,
  isTvUserAgent,
  keyAction,
  pickNext,
  remoteSkips,
  restoreReady,
  restoreTarget,
  zoomFor
} from "./tvCore.js";
import { pref, setPref } from "./prefs.js";
import { back, onRoute, parseRoute } from "./router.js";
import { topSheet } from "./sheet.js";
import { openStartScreen, startScreenKey } from "./tvStart.js";
import { initPointerRails } from "./tvPointer.js";

export { isTvMode };

const root = document.documentElement;
const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
// Fixed bars over the page. The arrows reach them only when nothing on the
// page itself lies that way, so Up and Down scroll the page first.
// The Continue here bar too: as page content it would take Down from the
// lowest row and cover the next one.
const CHROME = ".tabbar, .page-back, .detail-topbar, .entity-topbar, .download-chip, .handoff-bar";
// Back buttons: Back on the remote does their job, so a page never starts on one.
const BACK_BUTTONS = ".page-back, .set-back";
const NOT_TEXT = /^(button|checkbox|radio|range|submit|reset|color|file|image|hidden)$/i;

let zoom = 1;
let probe = null;
let lastRect = null;
let focusing = false; // focusEl is moving focus (it measures the new place itself)
let seq = 0; // counts route changes and handled keys, to tell which came last
let keySeq = 0;
let lastRouteSeq = 0;
let routeJustChanged = false;
// page address -> { ref, rect }: a weak link to the element focused there (only
// Home is kept when you leave it, so other pages' elements can be freed) and
// its box, to find the nearest card when the page comes back rebuilt.
const savedFocus = new Map();
let shownHash = location.hash;

// The CSS zoom of the page: 1 when TV mode is off.
export function tvZoom() {
  return isTvMode() ? zoom : 1;
}

function wantsTv() {
  const mode = pref("tv.mode", "auto");
  if (mode === "on") return true;
  if (mode === "off") return false;
  return isTvUserAgent(navigator.userAgent);
}

// ?tv=1 or ?tv=0 in the address turns TV mode on or off on this device, then
// leaves the address so a reload doesn't do it again.
function readQuery() {
  let params;
  try {
    params = new URLSearchParams(location.search);
  } catch (_) {
    return;
  }
  const value = params.get("tv");
  if (value === null) return;
  if (value === "1") setPref("tv.mode", "on");
  else if (value === "0") setPref("tv.mode", "off");
  params.delete("tv");
  const rest = params.toString();
  try {
    history.replaceState(
      history.state,
      "",
      location.pathname + (rest ? `?${rest}` : "") + location.hash
    );
  } catch (_) {
    /* ignore */
  }
}

function applyZoom() {
  const next = zoomFor(window.innerWidth);
  if (next === zoom && (next === 1 || root.style.zoom)) return;
  zoom = next;
  root.style.zoom = zoom === 1 ? "" : String(zoom);
}

// Run fn once the page has drawn the change that's under way.
function later(fn, ms = 50) {
  requestAnimationFrame(() => setTimeout(fn, ms));
}

function isTyping(el) {
  if (!el) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA") return true;
  return el.tagName === "INPUT" && !NOT_TEXT.test(el.type || "");
}

// Elements with a click handler that the touch app never made focusable.
function prepare(scope) {
  scope
    .querySelectorAll(".hero:not([tabindex]), .folder-banner:not([tabindex])")
    .forEach((el) => el.setAttribute("tabindex", "0"));
  // The hero's dots: Left and Right on the hero change the item instead.
  scope
    .querySelectorAll(".hero-dot:not([tabindex])")
    .forEach((el) => el.setAttribute("tabindex", "-1"));
}

// Visible focusable elements in `scope`, in page order, with their boxes.
function focusables(scope) {
  prepare(scope);
  const out = [];
  const nodes = scope.querySelectorAll(FOCUSABLE);
  // Only what's within a screen and a bit up or down: one key press never
  // goes further than the next row, and skipping the rest keeps each press
  // quick on a long page.
  const view = viewRect();
  const reach = Math.max(view.height, 1) * 1.25;
  const top = view.top - reach;
  const bottom = view.bottom + reach;
  // Measuring is what makes a press slow on a TV, so whole rows are checked
  // first (a row off screen isn't even laid out, and measuring its cards
  // would make the TV lay it out), and a row stops being measured once its
  // cards are more than half a screen past the right edge.
  const rowNear = new Map();
  const tracksDone = new Set();
  const farRight = view.right + Math.max(view.width, 1) / 2;
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    // Disabled, or out of the tab order (the hero's dots match "button").
    if (remoteSkips(el)) continue;
    const row = el.closest(".row");
    if (row) {
      let near = rowNear.get(row);
      if (near === undefined) {
        const box = row.getBoundingClientRect();
        near = !(box.bottom < top || box.top > bottom);
        rowNear.set(row, near);
      }
      if (!near) continue;
    }
    const track = row ? el.closest(".row-track") : null;
    if (track && tracksDone.has(track)) continue;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    if (rect.bottom < top || rect.top > bottom) continue;
    if (track && rect.left > farRight) {
      tracksDone.add(track);
      continue;
    }
    if (el.closest("[inert], [aria-hidden='true'], .is-closing")) continue;
    // Cards in a row are never hidden this way; skipping the style read for
    // them keeps a press cheap.
    if (!track) {
      const style = getComputedStyle(el);
      // Hidden, or faded out and not tappable (the hidden tab bar).
      if (style.visibility === "hidden" || style.pointerEvents === "none") continue;
    }
    out.push({ el, rect });
  }
  return out;
}

// Left and Right inside a row of cards: the card next to this one, found
// without measuring anything. Null at either end of the row, or outside one.
function nextInRow(active, dir) {
  const track = active && active.closest(".row-track");
  if (!track || (dir !== "left" && dir !== "right")) return null;
  let item = active;
  while (item.parentElement && item.parentElement !== track) item = item.parentElement;
  if (item.parentElement !== track) return null;
  let sibling = dir === "right" ? item.nextElementSibling : item.previousElementSibling;
  while (sibling) {
    const target = sibling.matches(FOCUSABLE) ? sibling : sibling.querySelector(FOCUSABLE);
    if (target && !remoteSkips(target) && !target.closest("[inert], [aria-hidden='true']"))
      return target;
    sibling = dir === "right" ? sibling.nextElementSibling : sibling.previousElementSibling;
  }
  return null;
}

// The window in the same units as getBoundingClientRect (which differ with
// CSS zoom between Chrome versions): a hidden fixed box that fills it.
function viewRect() {
  if (!probe || !probe.isConnected) {
    probe = document.createElement("div");
    probe.className = "tv-probe";
    probe.setAttribute("aria-hidden", "true");
    document.body.append(probe);
  }
  return probe.getBoundingClientRect();
}

// The top open sheet, or the whole page.
function currentScope() {
  const sheet = topSheet();
  return (sheet && sheet.panel && sheet.panel.isConnected && sheet.panel) || document.body;
}

function focusEl(el) {
  if (!el) return;
  focusing = true;
  try {
    el.focus({ preventScroll: true });
  } catch (_) {
    el.focus();
  }
  focusing = false;
  // Rails scroll sideways too.
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
  lastRect = el.getBoundingClientRect();
}

function centreDistance(a, b) {
  const dx = (a.left + a.right) / 2 - (b.left + b.right) / 2;
  const dy = (a.top + a.bottom) / 2 - (b.top + b.bottom) / 2;
  return dx * dx + dy * dy;
}

function nearestTo(rect, items) {
  let best = null;
  let bestDistance = Infinity;
  items.forEach((item) => {
    const d = centreDistance(rect, item.rect);
    if (d < bestDistance) {
      best = item;
      bestDistance = d;
    }
  });
  return best ? best.el : null;
}

// The element a page or sheet starts on: the first that isn't a back button
// or a text box (focusing a text box opens the TV's on-screen keyboard); in a
// sheet of options, the selected option. Null if there are only text boxes.
function firstOf(items, inSheet = false) {
  const selected = inSheet && items.find((item) => item.el.classList.contains("is-selected"));
  if (selected) return selected.el;
  const notText = items.filter((item) => !isTyping(item.el));
  const notBack = notText.find((item) => !item.el.matches(BACK_BUTTONS));
  return notBack ? notBack.el : notText.length ? notText[0].el : null;
}

// Somewhere for focus to go when nothing usable has it: near where it last
// was, else the start of the page (or sheet).
function recover(scope, items) {
  if (!items.length) return null;
  if (scope === document.body) {
    // Not back into a text box (that would open the keyboard again).
    const notText = items.filter((item) => !isTyping(item.el));
    if (lastRect) return nearestTo(lastRect, notText.length ? notText : items);
    const view = document.querySelector("main.view");
    const inView = items.filter((item) => view && view.contains(item.el));
    return firstOf(inView) || firstOf(items) || items[0].el;
  }
  return firstOf(items, true) || items[0].el;
}

function overlapsAcross(from, r, dir) {
  if (dir === "left" || dir === "right") return r.top < from.bottom && r.bottom > from.top;
  return r.left < from.right && r.right > from.left;
}

// One move per frame: a held arrow (or a fast double press) never queues up
// moves the TV hasn't drawn yet; the latest press runs on the next frame.
let moveFrame = 0;
let pendingDir = null;
function queueMove(dir) {
  if (moveFrame) {
    pendingDir = dir;
    return;
  }
  move(dir);
  moveFrame = requestAnimationFrame(() => {
    moveFrame = 0;
    const next = pendingDir;
    pendingDir = null;
    if (next) queueMove(next);
  });
}

function move(dir) {
  const scope = currentScope();
  // Along a row: straight to the next card, nothing to measure.
  const along = scope === document.body ? nextInRow(document.activeElement, dir) : null;
  if (along) {
    focusEl(along);
    return;
  }
  const items = focusables(scope);
  if (!items.length) return;
  const active = document.activeElement;
  const index = items.findIndex((item) => item.el === active);
  let from = index >= 0 ? items[index].rect : null;
  // Nothing has focus (a text box was left, or the focused card was redrawn):
  // move from where focus last was.
  if (!from && scope === document.body && lastRect) from = lastRect;
  if (!from) {
    focusEl(recover(scope, items));
    return;
  }
  // Left and Right on the home hero show the previous or next item.
  if (index >= 0 && (dir === "left" || dir === "right") && active.classList.contains("hero")) {
    const dots = active.querySelectorAll(".hero-dot");
    if (dots.length > 1) {
      let at = 0;
      dots.forEach((dot, i) => {
        if (dot.classList.contains("is-active")) at = i;
      });
      dots[(at + (dir === "right" ? 1 : -1) + dots.length) % dots.length].click();
    }
    return;
  }
  const view = viewRect();
  const fromChrome = index >= 0 && !!active.closest(CHROME);
  const page = [];
  const chrome = [];
  items.forEach((item, i) => {
    if (i === index) return;
    const r = item.rect;
    const across = overlapsAcross(from, r, dir);
    // Not in line with the focused element and off the side of the screen:
    // a card scrolled out of sight in another row. Skip it.
    if (!across && (r.right <= view.left || r.left >= view.right)) return;
    if (item.el.closest(CHROME)) {
      chrome.push({ id: i, rect: r });
      return;
    }
    // From a fixed bar, Up and Down go to what's on screen, not below it.
    if (fromChrome && (r.bottom <= view.top || r.top >= view.bottom)) return;
    page.push({ id: i, rect: r, heading: !!item.el.closest(".row-head") });
  });
  let id = null;
  if (fromChrome && (dir === "left" || dir === "right")) id = pickNext(from, chrome, dir);
  else {
    id = pickNext(from, page, dir);
    if (id === null) id = pickNext(from, chrome, dir);
  }
  if (id !== null) focusEl(items[id].el);
  else if (index < 0) focusEl(recover(scope, items));
}

function press() {
  const scope = currentScope();
  const active = document.activeElement;
  if (!active || active === document.body || !scope.contains(active)) {
    focusEl(recover(scope, focusables(scope)));
    return;
  }
  active.click();
}

function goBack(active, typing) {
  if (typing) {
    active.blur();
    return;
  }
  const sheet = topSheet();
  if (sheet) {
    sheet.close();
    return;
  }
  if (parseRoute().name !== "home") back();
  // As its own app on the TV, Back on Home leaves Nuvio (Hisense asks apps to).
  else if (isVidaaApp(navigator.userAgent)) window.close();
}

function onKey(event) {
  const active = document.activeElement;
  const typing = isTyping(active);
  let action = keyAction(event, { typing });
  // Back (Backspace on VIDAA) in an empty text box leaves the box.
  if (
    !action &&
    typing &&
    (event.key === "Backspace" || event.keyCode === 8) &&
    !active.isContentEditable &&
    !active.value
  )
    action = "back";
  // The start screen (full screen on OK) takes every key while it's up.
  if (startScreenKey(event, action)) return;
  if (!action) return;
  const once = action !== "up" && action !== "down" && action !== "left" && action !== "right";
  const repeat = !!event.repeat && once && action !== "ff" && action !== "rw";

  const dir = !once ? action : null;
  // The player handles the remote itself, unless a sheet is open over it
  // (Download, Other players): then the arrows, OK and Back work the sheet
  // like anywhere else, and only the media keys reach the player.
  if (
    parseRoute().name === "play" &&
    (!topSheet() || (!dir && action !== "ok" && action !== "back"))
  ) {
    event.preventDefault();
    event.stopPropagation();
    // held: an arrow kept down (the player moves along the bar faster).
    if (!repeat)
      window.dispatchEvent(
        new CustomEvent("nuvio:tvkey", { detail: { action, held: !!event.repeat } })
      );
    return;
  }

  // A slider takes Left and Right itself.
  if (
    (dir === "left" || dir === "right") &&
    active &&
    active.tagName === "INPUT" &&
    active.type === "range"
  )
    return;
  if (!dir && action !== "ok" && action !== "back") return; // media keys: nothing to do here
  event.preventDefault();
  event.stopPropagation();
  if (repeat) return;
  keySeq = ++seq;
  if (dir) queueMove(dir);
  else if (action === "ok") press();
  else goBack(active, typing);
}

// --- Focus after a page change ------------------------------------------------

function focusPage(name, preferred, routeSeq) {
  let tries = 0;
  let titleWaits = 0;
  const startView = document.querySelector("main.view");
  const before = startView ? startView.firstElementChild : null;
  const attempt = () => {
    // A newer page, or the remote was used since: leave focus alone.
    if (routeSeq !== lastRouteSeq || keySeq > routeSeq) return;
    if (name === "play" || topSheet()) return;
    const view = document.querySelector("main.view");
    // At launch any page counts (it may be the profile picker). Otherwise wait
    // for the new page to replace the old one (Home is kept, so not forever).
    const swapped =
      !name ||
      (document.body.dataset.route === name &&
        ((view && view.firstElementChild !== before) || tries >= 5));
    if (view && document.body.dataset.route && swapped) {
      const items = focusables(view).map((item) => ({ ...item, key: keyOf(item.el) }));
      // A rebuilt page's rows come in over a moment: wait up to 2 s for the
      // same title before settling for whatever is nearest.
      if (!restoreReady(preferred, items) && titleWaits < 10) {
        titleWaits += 1;
        setTimeout(attempt, 200);
        return;
      }
      const back = restoreTarget(preferred, items);
      if (back) {
        focusEl(back);
        return;
      }
      const first = firstOf(items);
      if (first) {
        focusEl(first);
        return;
      }
    }
    // The page is still loading: try again for a few seconds.
    tries += 1;
    if (tries < 50) setTimeout(attempt, 200);
  };
  later(attempt);
}

function onRouteChange(route, direction) {
  const active = document.activeElement;
  const view = document.querySelector("main.view");
  if (active && view && view.contains(active)) {
    savedFocus.delete(shownHash);
    savedFocus.set(shownHash, saveFocus(active));
    if (savedFocus.size > 30) savedFocus.delete(savedFocus.keys().next().value);
  }
  shownHash = location.hash;
  lastRouteSeq = ++seq;
  lastRect = null;
  routeJustChanged = true;
  setTimeout(() => (routeJustChanged = false), 0);
  focusPage(
    route.name,
    direction === "back" ? savedPlace(savedFocus.get(location.hash)) : null,
    lastRouteSeq
  );
}

// What stays the same for a card when Home is rebuilt: its link.
function keyOf(el) {
  return (el && (el.getAttribute?.("href") || el.dataset?.id)) || null;
}

function saveFocus(el) {
  const r = el.getBoundingClientRect();
  const rect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  return { ref: typeof WeakRef === "function" ? new WeakRef(el) : null, rect, key: keyOf(el) };
}

function savedPlace(saved) {
  if (!saved) return null;
  const el = saved.ref ? saved.ref.deref() : null;
  return { el: el && el.isConnected ? el : null, rect: saved.rect, key: saved.key };
}

// Home rebuilt in place by a sync (main.js says so just before): keep the
// remote's place on the card nearest the one that had focus.
window.addEventListener("nuvio:home-rebuild", () => {
  if (!isTvMode()) return;
  const active = document.activeElement;
  const view = document.querySelector("main.view");
  const saved = active && view && view.contains(active) ? saveFocus(active) : null;
  lastRouteSeq = ++seq;
  focusPage("home", saved ? { el: null, rect: saved.rect, key: saved.key } : null, lastRouteSeq);
});

// --- Sheets: focus moves in when one opens and back out when it closes -------

const openers = new Map(); // sheet backdrop -> { el, rect } focused before it opened

function focusInSheet(backdrop) {
  let tries = 0;
  const attempt = () => {
    const sheet = topSheet();
    if (!sheet || !backdrop.contains(sheet.panel) || !backdrop.isConnected) return;
    if (backdrop.contains(document.activeElement)) return;
    const first = firstOf(focusables(sheet.panel), true);
    if (first) focusEl(first);
    else if ((tries += 1) < 25) setTimeout(attempt, 200);
  };
  later(attempt);
}

function sheetClosed(backdrop) {
  if (!openers.has(backdrop)) return;
  const opener = openers.get(backdrop);
  openers.delete(backdrop);
  // A page change closes sheets too; the new page sets focus itself.
  if (routeJustChanged) return;
  const active = document.activeElement;
  if (active && active !== document.body && !backdrop.contains(active)) return;
  const scope = currentScope();
  const items = focusables(scope);
  if (opener && opener.el.isConnected && items.some((item) => item.el === opener.el)) {
    focusEl(opener.el);
    return;
  }
  // The page was rebuilt (a setting changed): the nearest element to where it was.
  if (opener) lastRect = opener.rect;
  focusEl(recover(scope, items));
}

function watchSheets() {
  const observer = new MutationObserver((records) => {
    records.forEach((record) => {
      if (record.type === "attributes") {
        if (record.target.classList.contains("is-closing")) sheetClosed(record.target);
        return;
      }
      record.addedNodes.forEach((node) => {
        if (node.nodeType !== 1 || !node.classList.contains("sheet-backdrop")) return;
        const active = document.activeElement;
        openers.set(
          node,
          active && active !== document.body
            ? { el: active, rect: active.getBoundingClientRect() }
            : null
        );
        observer.observe(node, { attributes: true, attributeFilter: ["class"] });
        focusInSheet(node);
      });
      record.removedNodes.forEach((node) => {
        if (node.nodeType === 1) sheetClosed(node);
      });
    });
  });
  observer.observe(document.body, { childList: true });
}

// The pointer hides while the keys are in use and comes back when it moves.
// Chrome sends a mousemove without movement after a scroll: only a real move
// (a new screen position since the last one) shows the pointer.
function watchPointer() {
  let x = null;
  let y = null;
  // With the TV browser's pointer, what it points at gets the focus ring, as
  // the arrows would give it (not text boxes: that opens the keyboard).
  document.addEventListener(
    "mouseover",
    (event) => {
      if (root.classList.contains("tv-keys")) return;
      const target = event.target && event.target.closest ? event.target.closest(FOCUSABLE) : null;
      if (!target || target === document.activeElement || isTyping(target)) return;
      if (remoteSkips(target) || target.closest("[inert], .tv-start")) return;
      try {
        target.focus({ preventScroll: true });
      } catch (_) {
        /* ignore */
      }
    },
    true
  );
  window.addEventListener(
    "keydown",
    () => {
      if (!root.classList.contains("tv-keys")) root.classList.add("tv-keys");
    },
    true
  );
  window.addEventListener(
    "mousemove",
    (event) => {
      const moved = x !== null && (event.screenX !== x || event.screenY !== y);
      x = event.screenX;
      y = event.screenY;
      if (moved && root.classList.contains("tv-keys")) root.classList.remove("tv-keys");
    },
    { capture: true, passive: true }
  );
}

// The tab bar sits at the top on the TV and steps out of the way once the
// page scrolls (tv.css), so it never covers a row.
function watchScroll() {
  let queued = false;
  const sync = () => {
    queued = false;
    root.classList.toggle("tv-scrolled", window.scrollY > 40);
  };
  window.addEventListener(
    "scroll",
    () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(sync);
    },
    { passive: true }
  );
  sync();
}

// Turns TV mode on when the setting (or Auto on a TV browser) says so.
// Call once at launch, before the tab bar is made.
export function initTvMode() {
  readQuery();
  // Changing the setting reloads the app, on or off (not when the option
  // that's already set is chosen again).
  const modeAtStart = pref("tv.mode", "auto");
  window.addEventListener("nuvio:pref", (event) => {
    if (!event.detail || event.detail.key !== "tv.mode") return;
    if (pref("tv.mode", "auto") !== modeAtStart) location.reload();
  });
  if (!wantsTv()) return;
  root.classList.add("tv");
  applyZoom();
  watchScroll();
  window.addEventListener("resize", applyZoom);
  window.addEventListener("keydown", onKey, true);
  watchPointer();
  initPointerRails();
  document.addEventListener(
    "focusin",
    (event) => {
      // focusEl measures after scrolling; only other focus changes here.
      if (!focusing && event.target && event.target.getBoundingClientRect)
        lastRect = event.target.getBoundingClientRect();
    },
    true
  );
  onRoute(onRouteChange);
  watchSheets();
  // The first page (shown at launch, after the splash), once the start
  // screen has put Nuvio full screen. Leaving full screen brings it back.
  const focusFirst = () => {
    lastRouteSeq = ++seq;
    focusPage(null, null, lastRouteSeq);
  };
  // As its own app on the TV, Nuvio is already full screen: no start screen.
  if (isVidaaApp(navigator.userAgent)) {
    focusFirst();
    return;
  }
  openStartScreen(focusFirst);
  const onFullscreenChange = () => {
    if (isFullscreen(document)) return;
    // Back to where focus was once it's full screen again.
    const was = document.activeElement;
    openStartScreen(() => {
      if (was && was !== document.body && was.isConnected) focusEl(was);
      else focusFirst();
    });
  };
  document.addEventListener("fullscreenchange", onFullscreenChange);
  document.addEventListener("webkitfullscreenchange", onFullscreenChange);
}
