// The pure part of "Share your setup" (setupShare.js): turning a setup into
// the code after "#setup=" and back, and checking what a link carries.
// No DOM or storage here, so it runs under Node in
// scripts/touch/setupShare.test.mjs.

export const MAX_ADDONS = 60;
// TMDB and MDBList keys ("tmdb.key", "mdb.key"): only shared when ticked.
export const KEY_PREF = /(^|\.)key$/i;
// Settings that belong to this phone or this person, never shared: TV and
// device ones, whether push alerts are set up here, recent searches, and the
// Nuvio account's own switches.
const LOCAL_PREF = /^(tv\.|device\.|notif\.push$|search\.recent$|nuvio\.)/;

export function isSharedPref(key) {
  return /^[\w.]{1,60}$/.test(key) && !LOCAL_PREF.test(key);
}

function toBase64Url(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text) {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "="));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function pipe(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

// "z" + deflated JSON where the browser can compress, else "j" + plain JSON.
export async function encodeSetup(setup) {
  const json = new TextEncoder().encode(JSON.stringify(setup));
  if (typeof CompressionStream === "function") {
    try {
      return `z${toBase64Url(await pipe(json, new CompressionStream("deflate-raw")))}`;
    } catch (_) {
      /* fall through to plain */
    }
  }
  return `j${toBase64Url(json)}`;
}

const isLink = (u) => typeof u === "string" && u.length <= 2000 && /^https?:\/\/\S+$/i.test(u);

// Checks everything in the link; anything unexpected is dropped, never run.
export function cleanSetup(data) {
  if (!data || typeof data !== "object" || data.v !== 1) return null;
  const addons = Array.isArray(data.addons)
    ? [...new Set(data.addons.filter(isLink))].slice(0, MAX_ADDONS)
    : [];
  if (!addons.length) return null;
  const disabled = Array.isArray(data.disabled)
    ? [...new Set(data.disabled.filter((u) => addons.includes(u)))]
    : [];
  const prefs = {};
  if (data.prefs && typeof data.prefs === "object" && !Array.isArray(data.prefs)) {
    for (const [key, value] of Object.entries(data.prefs)) {
      if (!isSharedPref(key)) continue;
      const kind = typeof value;
      // Plain values only. No null either: it would read back as a setting
      // that is set to nothing instead of the app's default.
      if (kind !== "string" && kind !== "number" && kind !== "boolean") continue;
      if (kind === "number" && !Number.isFinite(value)) continue;
      if (kind === "string" && value.length > 2000) continue;
      prefs[key] = value;
    }
  }
  const from = typeof data.from === "string" ? data.from.trim().slice(0, 30) : "";
  return { v: 1, from, addons, disabled, prefs };
}

export async function decodeSetup(code) {
  try {
    const text = String(code || "");
    const kind = text[0];
    if (kind !== "z" && kind !== "j") return null;
    let bytes = fromBase64Url(text.slice(1));
    if (kind === "z") bytes = await pipe(bytes, new DecompressionStream("deflate-raw"));
    return cleanSetup(JSON.parse(new TextDecoder().decode(bytes)));
  } catch (_) {
    return null;
  }
}

// An add-on link with its own settings in it (Torrentio, Comet, MediaFusion
// and the like keep debrid keys there), as opposed to a plain one such as
// Cinemeta's. A guess from the link's shape: a long part before the manifest.
export function carriesLogin(url) {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    return parts.slice(0, -1).some((p) => p.length >= 16 || /[|=%]/.test(p));
  } catch (_) {
    return false;
  }
}

export function hostOf(url) {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch (_) {
    return url;
  }
}

// What a TMDB or MDBList setting is called on screen.
export function keyLabel(key) {
  if (key.startsWith("tmdb")) return "TMDB";
  if (key.startsWith("mdb")) return "MDBList";
  return key;
}
