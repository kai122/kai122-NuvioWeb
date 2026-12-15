// Swipe brightness and volume in the player (see screens/player.js): the
// rules, kept apart from the page so they can be tested.
// - Swipe up or down on the left half: brightness. On the right half: volume.
// - Sideways swipes stay as seeking, so a swipe only counts as up/down when it
//   is clearly more up/down than sideways.
// - Swipes that start at the very top or bottom of the screen belong to iPadOS
//   (Control Centre, notifications, the Home Screen), so they're left alone.

// How far a finger moves (px) before a swipe is up/down rather than a tap.
export const LEVEL_START_PX = 20;
// Up/down must beat sideways by this much, else it's left for seeking.
const LEVEL_RATIO = 1.5;
// Top and bottom strips that iPadOS uses for its own swipes.
export const EDGE_PX = 48;
// A swipe over this share of the player's height goes from 0% to 100%.
const FULL_SWIPE_SHARE = 0.6;
// The darkest the picture can go: never black, so it can always be found.
export const MIN_BRIGHTNESS = 0.15;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// Is this movement an up/down swipe?
export function isLevelSwipe(dx, dy) {
  return Math.abs(dy) > LEVEL_START_PX && Math.abs(dy) > Math.abs(dx) * LEVEL_RATIO;
}

// Which level a swipe changes, from where it started in the player.
export function levelSide(x, left, width) {
  return x - left < width / 2 ? "brightness" : "volume";
}

// Swipes from the top or bottom edge are the system's, not the player's.
export function inEdgeZone(y, top, height, edge = EDGE_PX) {
  return y - top < edge || top + height - y < edge;
}

// The level after a swipe: up raises, down lowers. dy is the finger's move
// down the screen in px since the swipe started (negative = up).
export function levelAfterSwipe(start, dy, height, min = 0) {
  if (!(height > 0)) return clamp(start, min, 1);
  const change = -dy / (height * FULL_SWIPE_SHARE);
  return clamp(start + change, min, 1);
}

// How dark the dimming layer over the video is for a brightness level.
export function dimOpacity(brightness) {
  return Number((1 - clamp(brightness, MIN_BRIGHTNESS, 1)).toFixed(3));
}

// The percentage shown while swiping.
export function levelPercent(level) {
  return `${Math.round(clamp(level, 0, 1) * 100)}%`;
}

// On the iPad, a web app can't set a video's volume itself (iPadOS keeps it
// at the device's volume), so the player changes it by passing the sound
// through the app's own volume control (Web Audio). That only works when the
// app is allowed to read the sound: videos the app feeds itself (downloads,
// repackaged MKVs and hls.js, all "blob:" links) or files from this site.
// For any other link the sound would go silent, so it's never done.
export function canRouteAudio(src, pageOrigin) {
  const link = String(src || "");
  if (!link) return false;
  if (link.startsWith("blob:")) return true;
  try {
    return new URL(link).origin === pageOrigin;
  } catch (_) {
    return false;
  }
}
