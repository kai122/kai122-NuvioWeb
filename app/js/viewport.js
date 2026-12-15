// The window's real size, kept in --app-w and --app-h on <html>.
//
// On iPad a Home Screen app's window can be resized and moved (Stage Manager,
// Split View, rotation). WebKit doesn't always move fixed elements to the new
// size straight away: a bar pinned to "bottom: 10px" can stay where the old
// window ended and float over the page. Fixed chrome is therefore placed from
// the top, using the size measured here, and re-measured a few times while the
// window settles (Stage Manager animates the resize).
//
// In TV mode the page is drawn with CSS zoom (tv.js), so the size is given in
// the page's own (unzoomed) pixels: the measured size divided by the zoom.
import { tvZoom } from "./tv.js";

const root = document.documentElement;
let frame = 0;
let timers = [];
let last = "";

function typing() {
  const el = document.activeElement;
  return !!el && (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName));
}

function measure() {
  frame = 0;
  const vv = window.visualViewport;
  const zoom = tvZoom();
  const width = Math.round((window.innerWidth || root.clientWidth) / zoom);
  let height = window.innerHeight || root.clientHeight;
  // The visual viewport follows the window more closely, but it also shrinks
  // for the on-screen keyboard: then keep the window's own height so the tab
  // bar and sheets don't jump up while typing.
  if (vv && !typing() && Math.abs((vv.scale || 1) - 1) < 0.01) height = vv.height;
  height = Math.round(height / zoom);
  if (!(width > 0 && height > 0)) return;
  const key = `${width}x${height}`;
  if (key === last) return;
  last = key;
  root.style.setProperty("--app-w", `${width}px`);
  root.style.setProperty("--app-h", `${height}px`);
  // Ask WebKit to place fixed elements again (it does on a scroll).
  window.scrollTo(window.scrollX, window.scrollY);
  window.dispatchEvent(new CustomEvent("nuvio:viewport", { detail: { width, height } }));
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(measure);
  timers.forEach(clearTimeout);
  timers = [150, 400, 900].map((ms) => setTimeout(measure, ms));
}

export function watchViewport() {
  measure();
  window.addEventListener("resize", schedule, { passive: true });
  window.addEventListener("orientationchange", schedule, { passive: true });
  window.addEventListener("pageshow", schedule);
  window.visualViewport?.addEventListener("resize", schedule, { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") schedule();
  });
  // Typing ends: the keyboard rule above no longer applies. Only when a text
  // field loses focus: on the TV focus moves on every remote press.
  document.addEventListener("focusout", (event) => {
    const el = event.target;
    if (el && (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName || "")))
      setTimeout(schedule, 50);
  });
}
