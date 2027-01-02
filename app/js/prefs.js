// App preferences (settings). Stored per device in localStorage and applied to
// the page through CSS variables so every screen picks them up at once.
import { THEMES } from "./settings/schema.js";

const PREFIX = "nuvioTouch.pref.";
// When each setting was last changed on this device (key -> ms), so the
// settings sync between devices (companionSync.js) can keep the newest.
const TIMES_KEY = "nuvioTouch.prefTimes";

function readTimes() {
  try {
    const raw = JSON.parse(localStorage.getItem(TIMES_KEY) || "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch (_) {
    return {};
  }
}

function stampTimes(keys, at = Date.now()) {
  if (!keys.length) return;
  try {
    const times = readTimes();
    for (const key of keys) times[key] = at;
    localStorage.setItem(TIMES_KEY, JSON.stringify(times));
  } catch (_) {
    /* storage blocked */
  }
}

export function pref(key, fallback) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

export function setPref(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch (_) {
    /* storage blocked: the change still applies for this session */
  }
  stampTimes([key]);
  applyDisplayPrefs();
  window.dispatchEvent(new CustomEvent("nuvio:pref", { detail: { key, value } }));
}

export function clearPrefs(prefixes) {
  const cleared = [];
  try {
    for (const name of Object.keys(localStorage)) {
      if (!name.startsWith(PREFIX)) continue;
      if (prefixes.some((p) => name.startsWith(PREFIX + p))) {
        localStorage.removeItem(name);
        cleared.push(name.slice(PREFIX.length));
      }
    }
  } catch (_) {
    /* ignore */
  }
  // A reset is a change too: the other devices go back to the defaults.
  stampTimes(cleared);
  applyDisplayPrefs();
  window.dispatchEvent(new CustomEvent("nuvio:pref", { detail: { key: "*", value: null } }));
}

// Settings that belong to this device and stay out of backups: "tv." ones
// (a backup made on the TV must not turn TV mode on on the iPad) and
// "device." ones (like the iPad's 1080p and the TV's 4K source order).
function deviceOnly(key) {
  return key.startsWith("tv.") || key.startsWith("device.");
}

export function allPrefs() {
  const out = {};
  try {
    for (const name of Object.keys(localStorage)) {
      if (!name.startsWith(PREFIX)) continue;
      const key = name.slice(PREFIX.length);
      if (!deviceOnly(key)) out[key] = JSON.parse(localStorage.getItem(name));
    }
  } catch (_) {
    /* ignore */
  }
  return out;
}

export function importPrefs(data) {
  if (!data || typeof data !== "object") return 0;
  let count = 0;
  const changed = [];
  for (const [key, value] of Object.entries(data)) {
    if (!/^[\w.]{1,60}$/.test(key) || deviceOnly(key)) continue;
    if (typeof value === "object" && value !== null) continue; // only plain values
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(value));
      count += 1;
      changed.push(key);
    } catch (_) {
      /* ignore */
    }
  }
  stampTimes(changed);
  applyDisplayPrefs();
  window.dispatchEvent(new CustomEvent("nuvio:pref", { detail: { key: "*", value: null } }));
  return count;
}

// --- Settings sync between devices ---------------------------------------------
// Settings that stay on each device even when the others sync: the ones above
// that stay out of backups, turning the upload to Nuvio on or off, the Home
// Screen alert sign-up, the subtitle delay (it depends on the screen playing)
// and recent searches.
const NEVER_SYNCED = new Set(["nuvio.upload", "notif.push", "subs.offset", "search.recent"]);
// Shared between the phone and the iPad, but the TV keeps its own: how the
// app looks and the subtitles' size and style (it's a big screen seen from
// the sofa), and the player's settings (the TV plays video its own way),
// apart from the languages and the skip and next-episode choices.
const TV_KEEPS = ["poster.", "depth.", "theme", "amoled", "liquidGlass", "pb.", "subs."];
const TV_SHARES = new Set([
  "pb.audioLang",
  "pb.audioLang2",
  "pb.autoNext",
  "pb.skipIntro",
  "pb.autoSkip",
  "pb.binge",
  "subs.lang",
  "subs.lang2",
  "subs.forced",
  "subs.builtin",
  "subs.preferredOnly",
  "subs.stripSdh"
]);
const tvKeeps = (key) =>
  !TV_SHARES.has(key) && TV_KEEPS.some((p) => key === p || key.startsWith(p));

export function isSyncedPref(key, { tv = false } = {}) {
  if (typeof key !== "string" || !/^[\w.]{1,60}$/.test(key)) return false;
  if (deviceOnly(key) || NEVER_SYNCED.has(key)) return false;
  return !(tv && tvKeeps(key));
}

// The first time this runs on a device, its settings so far get a starting
// time, so they can be shared too. The iPad's count as a little newer, so the
// first sync brings the phone and TV to the iPad's choices (any change made
// after that, on any device, is newer still).
function seedTimes() {
  try {
    if (localStorage.getItem(TIMES_KEY) !== null) return;
    const nav = typeof navigator === "undefined" ? {} : navigator;
    const ua = String(nav.userAgent || "");
    const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && Number(nav.maxTouchPoints) > 1);
    const times = {};
    for (const name of Object.keys(localStorage)) {
      if (!name.startsWith(PREFIX)) continue;
      const key = name.slice(PREFIX.length);
      if (!deviceOnly(key)) times[key] = ipad ? 2 : 1;
    }
    localStorage.setItem(TIMES_KEY, JSON.stringify(times));
  } catch (_) {
    /* storage blocked */
  }
}

// This device's settings to share: { key: [value, changedAt] }. A setting
// that was reset has the value null, so the others reset it too. Settings
// never changed on this device are left out, so a new device doesn't send
// its defaults over the others' choices.
export function syncedPrefs(options = {}) {
  const out = {};
  const times = readTimes();
  for (const [key, at] of Object.entries(times)) {
    if (!isSyncedPref(key, options) || !(Number(at) > 0)) continue;
    let value = null;
    try {
      const raw = localStorage.getItem(PREFIX + key);
      value = raw === null ? null : JSON.parse(raw);
    } catch (_) {
      continue;
    }
    if (value !== null && JSON.stringify(value).length > 4000) continue;
    out[key] = [value, Number(at)];
  }
  return out;
}

// Takes the other devices' newer settings. Returns the keys that changed.
export function applySyncedPrefs(remote, options = {}) {
  if (!remote || typeof remote !== "object" || Array.isArray(remote)) return [];
  const times = readTimes();
  const changed = [];
  for (const [key, entry] of Object.entries(remote)) {
    if (!isSyncedPref(key, options) || !Array.isArray(entry)) continue;
    const [value, at] = entry;
    if (!(Number(at) > (Number(times[key]) || 0))) continue;
    try {
      if (value === null) localStorage.removeItem(PREFIX + key);
      else localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch (_) {
      continue;
    }
    times[key] = Number(at);
    changed.push(key);
  }
  if (!changed.length) return changed;
  try {
    localStorage.setItem(TIMES_KEY, JSON.stringify(times));
  } catch (_) {
    /* ignore */
  }
  applyDisplayPrefs();
  window.dispatchEvent(
    new CustomEvent("nuvio:pref", { detail: { key: "*", value: null, synced: true } })
  );
  return changed;
}

// Widths come from the app's presets (104 to 140 dp, default 126). Height is
// always 3/2 of the width, exactly like the native card.
export function applyDisplayPrefs() {
  const root = document.documentElement;
  const width = Number(pref("poster.width", 126)) || 126;
  const radius = Number(pref("poster.radius", 12));
  root.style.setProperty("--poster-w", `${width}px`);
  root.style.setProperty("--poster-h", `${Math.round((width * 3) / 2)}px`);
  root.style.setProperty("--poster-r", `${Number.isFinite(radius) ? radius : 12}px`);
  root.classList.toggle("hide-poster-labels", !!pref("poster.hideLabels", false));
  root.classList.toggle("no-glass", !pref("liquidGlass", true));
  const depth = !!pref("depth.on", false);
  root.classList.toggle("depth-on", depth);
  const edge = { subtle: 0.1, balanced: 0.18, bold: 0.32 }[pref("depth.edge", "balanced")] ?? 0.18;
  const sheen = { off: 0, soft: 0.07, bright: 0.16 }[pref("depth.sheen", "soft")] ?? 0.07;
  root.style.setProperty("--depth-edge", String(edge));
  root.style.setProperty("--depth-sheen", String(sheen));

  const theme =
    THEMES.find((t) => t.id === pref("theme", "White")) || THEMES.find((t) => t.id === "White");
  const amoled = !!pref("amoled", false);
  if (theme) {
    root.style.setProperty("--bg", amoled ? "#000000" : theme.bg);
    root.style.setProperty("--surface", theme.surface);
    root.style.setProperty("--surface-card", theme.card);
    root.style.setProperty("--accent", theme.accent);
    root.style.setProperty("--on-accent", theme.onAccent);
    if (theme.focus) root.style.setProperty("--focus-bg", theme.focus);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", amoled ? "#000000" : theme.bg);
  }
}

seedTimes();
applyDisplayPrefs();
