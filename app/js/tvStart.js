// The TV start screen: shown each time Nuvio opens in TV mode. One press of
// OK (or a click with the TV's pointer) puts the page into full screen, which
// hides the TV browser's address bar and tabs so Nuvio fills the screen like
// an app. Full screen needs that press: browsers only allow it after one.
//
// It also shows a small line about the screen and the last key the remote
// sent, so a photo of it tells us how the TV's browser behaves.
//
// Keep this file free of syntax newer than Chrome 100.
import { describeKey, fullscreenMethod, isFullscreen } from "./tvCore.js";

let overlay = null;
let startButton = null;
let info = null;
let lastKey = "none yet";
let pointerSeen = false;
let onClosed = null;

export function startScreenOpen() {
  return !!(overlay && overlay.isConnected);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function infoText() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const s = window.screen || {};
  const dpr = window.devicePixelRatio || 1;
  const full = fullscreenMethod(document.documentElement) ? "yes" : "no";
  return `Window ${w}x${h} · screen ${s.width || "?"}x${s.height || "?"} · scale ${dpr} · full screen ${full} · last key ${lastKey} · pointer ${pointerSeen ? "yes" : "no"}`;
}

function refreshInfo() {
  if (info) info.textContent = infoText();
}

// Asks for full screen. Must run inside the press (a keydown or a click).
export function goFullscreen() {
  const target = document.documentElement;
  const method = fullscreenMethod(target);
  if (!method || isFullscreen(document)) return;
  try {
    const result = target[method]();
    if (result && typeof result.catch === "function") result.catch(() => {});
  } catch (_) {
    /* the browser said no: Nuvio still works, with the browser's bars */
  }
}

function close() {
  if (!overlay) return;
  const node = overlay;
  overlay = null;
  node.classList.add("is-leaving");
  document.querySelectorAll("[data-tv-start-inert]").forEach((n) => {
    n.removeAttribute("inert");
    n.removeAttribute("data-tv-start-inert");
  });
  setTimeout(() => node.remove(), 250);
  if (onClosed) onClosed();
}

function start() {
  goFullscreen();
  close();
}

// Handles a key while the start screen is open. Returns true if it took it.
export function startScreenKey(event, action) {
  if (!startScreenOpen()) return false;
  lastKey = describeKey(event);
  refreshInfo();
  event.preventDefault();
  event.stopPropagation();
  if (action === "ok") start();
  else if (startButton && document.activeElement !== startButton) startButton.focus();
  return true;
}

// Shows the start screen. `closed` runs when it goes (focus the page then).
export function openStartScreen(closed) {
  if (startScreenOpen() || !document.body) return;
  onClosed = closed || null;
  overlay = el("div", "tv-start");
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-label", "Nuvio TV");
  const inner = el("div", "tv-start-inner");
  const logo = el("img", "tv-start-logo");
  logo.src = "../assets/brand/app_logo_wordmark.png";
  logo.alt = "Nuvio";
  startButton = el("button", "play-button tv-start-button", "Press OK to start");
  startButton.type = "button";
  startButton.addEventListener("click", start);
  const hint = el(
    "p",
    "tv-start-hint",
    "Nuvio opens full screen, like an app. Use the arrows to move and OK to choose."
  );
  info = el("p", "tv-start-info");
  inner.append(logo, startButton, hint);
  overlay.append(el("div", "splash-glow"), inner, info);
  // Everything behind it is out of reach until it goes.
  Array.prototype.forEach.call(document.body.children, (n) => {
    if (!n.hasAttribute("inert")) {
      n.setAttribute("inert", "");
      n.setAttribute("data-tv-start-inert", "");
    }
  });
  document.body.append(overlay);
  overlay.addEventListener(
    "mousemove",
    () => {
      if (!pointerSeen) {
        pointerSeen = true;
        refreshInfo();
      }
    },
    { passive: true }
  );
  refreshInfo();
  window.addEventListener("resize", refreshInfo);
  setTimeout(() => {
    if (startButton && startScreenOpen()) startButton.focus();
  }, 50);
}
