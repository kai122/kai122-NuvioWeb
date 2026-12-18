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

// --- Boost quiet audio (Settings > Playback > Audio) -------------------------
// Movies are mixed much quieter than TV shows and other apps, and 5.1 movie
// sound loses even more when a browser folds it down to two speakers (the
// centre channel, where the dialogue is, gets turned down). The boost puts
// the sound through the app's own Web Audio chain instead:
// 1. fold 5.1 to stereo with the dialogue at full level,
// 2. lift it (preGain), then a compressor raises quiet parts and holds loud
//    ones down (Web Audio adds its own make-up gain, about +9.6 dB here),
// 3. a limiter last, so explosions can't clip.
// "Auto" means strong on the TV (its remote's volume is the only control)
// and off elsewhere (the iPad keeps playing exactly as before).
export const BOOST_LEVELS = {
  light: { name: "light", preGain: 1, center: 1, surround: 0.71 },
  strong: { name: "strong", preGain: 2, center: 1, surround: 0.71 }
};
export const BOOST_COMPRESSOR = { threshold: -24, knee: 12, ratio: 3, attack: 0.01, release: 0.25 };
export const BOOST_LIMITER = { threshold: -2, knee: 0, ratio: 20, attack: 0.002, release: 0.1 };

export function boostLevel(setting, tv) {
  const value = String(setting || "auto");
  if (value === "auto") return tv ? BOOST_LEVELS.strong : null;
  return BOOST_LEVELS[value] || null;
}

// Stereo from the six 5.1 channels, in Web Audio's order: L, R, C, LFE, SL,
// SR. Stereo sources only have L and R, so they pass through unchanged; a
// mono source arrives as C and goes to both sides. The LFE (rumble) channel
// is left out, as in every standard fold-down.
export function downmixMatrix(level) {
  const c = level?.center ?? 1;
  const s = level?.surround ?? 0.71;
  return [
    [1, 0, c, 0, s, 0],
    [0, 1, c, 0, 0, s]
  ];
}

// If Web Audio gives nothing but silence on a device (some TV browsers play
// the sound in hardware the page can't reach), the boost would leave the
// video mute. After this many seconds of playing with not one sound sample,
// the player is reopened without it.
export const SILENT_AFTER_S = 8;
// Two silent starts in a row (not one movie that opens quietly) and the boost
// stays off on this device.
export const SILENT_STARTS_TO_GIVE_UP = 2;

// One check per second while the boost is on: "ok" once any sound came
// through, "silent" after SILENT_AFTER_S seconds of playing with none.
export function silenceVerdict({ heardSound, playedSeconds }) {
  if (heardSound) return "ok";
  return playedSeconds >= SILENT_AFTER_S ? "silent" : "wait";
}
