// TV mode with the TV browser's pointer: the Hisense browser moves a pointer
// with the remote's arrows and never hands the arrows to the page, so rows
// that scroll sideways get a big Back and Next button at each end while the
// pointer is over them. OK on a button moves the row by most of a screen.
//
// Hidden while the remote's keys drive the app (html.tv-keys). Keep this file
// free of syntax newer than Chrome 100.
import { icon } from "./dom.js";

const SCROLLERS = ".row-track, .season-tabs, .stream-chips, .folder-tabs";
const root = document.documentElement;

let current = null;
let prev = null;
let next = null;

function arrow(side) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `tv-rail-arrow is-${side}`;
  button.setAttribute("tabindex", "-1");
  button.setAttribute("aria-label", side === "left" ? "Scroll back" : "Scroll on");
  const glyph = icon(side === "left" ? "back" : "chevronRight", 34);
  if (glyph) button.append(glyph);
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!current) return;
    const by = Math.max(200, Math.round(current.clientWidth * 0.8));
    current.scrollBy({ left: side === "left" ? -by : by, behavior: "smooth" });
  });
  return button;
}

// Shows each button only where the row can still scroll that way.
function refresh() {
  if (!current || !current.isConnected) {
    detach();
    return;
  }
  const max = current.scrollWidth - current.clientWidth;
  prev.classList.toggle("is-shown", current.scrollLeft > 2);
  next.classList.toggle("is-shown", current.scrollLeft < max - 2);
}

function place() {
  const host = current.parentElement;
  host.classList.add("tv-rail-host");
  if (prev.parentElement !== host) host.append(prev, next);
  // offset* are in the page's own px (CSS zoom doesn't change them).
  const middle = current.offsetTop + current.offsetHeight / 2;
  prev.style.top = `${middle}px`;
  next.style.top = `${middle}px`;
  prev.style.left = `${current.offsetLeft}px`;
  next.style.left = `${current.offsetLeft + current.offsetWidth}px`;
}

function detach() {
  if (current) current.removeEventListener("scroll", refresh);
  current = null;
  if (prev) {
    prev.classList.remove("is-shown");
    next.classList.remove("is-shown");
  }
}

function attach(scroller) {
  if (scroller === current) return;
  detach();
  if (!scroller || !scroller.parentElement) return;
  if (scroller.scrollWidth - scroller.clientWidth < 4) return; // nothing to scroll
  current = scroller;
  current.addEventListener("scroll", refresh, { passive: true });
  place();
  refresh();
}

function onOver(event) {
  if (root.classList.contains("tv-keys")) {
    detach();
    return;
  }
  const target = event.target;
  if (!target || !target.closest) return;
  if (target.closest(".tv-rail-arrow")) return; // keep the row the button belongs to
  attach(target.closest(SCROLLERS));
}

// Call once, when TV mode turns on.
export function initPointerRails() {
  prev = arrow("left");
  next = arrow("right");
  document.addEventListener("mouseover", onOver, { capture: true, passive: true });
  window.addEventListener("keydown", detach, true);
  window.addEventListener("hashchange", detach);
}
