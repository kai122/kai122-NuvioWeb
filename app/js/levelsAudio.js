// The player's own volume, for swiping up and down on the right side.
// - Where the browser lets a page set a video's volume (the TV, computers),
//   the video's volume is used.
// - On the iPad it can't be set (iPadOS ties it to the device's volume), so
//   the sound is passed through a Web Audio gain control instead. This is
//   only switched on the first time the volume is lowered, and only for
//   videos the app may read the sound of (see canRouteAudio), because once
//   switched on it stays on for that video element.
// - One audio context is shared by every video and kept for the app's life:
//   iPadOS only lets it start from a tap, and after that any video can use it.
import { canRouteAudio } from "./levelsCore.js";

let settable = null;
let context = null;

// Can a page set a video's volume here? iPadOS reads back 1 whatever is set.
export function volumeSettable() {
  if (settable !== null) return settable;
  try {
    const probe = document.createElement("video");
    probe.volume = 0.5;
    settable = Math.abs(probe.volume - 0.5) < 0.01;
  } catch (_) {
    settable = false;
  }
  return settable;
}

function audioContextClass() {
  return window.AudioContext || window.webkitAudioContext || null;
}

// Start (or wake) the shared audio context. Call from a tap so iPadOS allows
// it; later calls also work outside a tap once it has started once.
export function wakeAudio() {
  const Ctx = audioContextClass();
  if (!Ctx) return Promise.resolve(false);
  try {
    if (!context) {
      // Plays like a video app: keeps playing with the iPad's silent mode on.
      if (navigator.audioSession) navigator.audioSession.type = "playback";
      context = new Ctx();
    }
    if (context.state === "running") return Promise.resolve(true);
    // Asked again each time: only a call made during a tap may start it.
    return Promise.race([
      context.resume().then(
        () => context.state === "running",
        () => false
      ),
      new Promise((resolve) => setTimeout(() => resolve(false), 1500))
    ]);
  } catch (_) {
    return Promise.resolve(false);
  }
}

export function suspendAudio() {
  if (context && context.state === "running") context.suspend().catch(() => {});
}

// Volume control for one video element.
export function createVolume(video, initial = 1) {
  let level = Math.min(1, Math.max(0, Number(initial)));
  if (!Number.isFinite(level)) level = 1;
  let gain = null; // set once the sound goes through Web Audio
  let routing = null; // a switch-over under way
  const routed = () => !!gain;

  // Can the level be changed for what's playing now?
  function canChange() {
    if (volumeSettable()) return true;
    if (gain) return true;
    return !!audioContextClass() && canRouteAudio(video.currentSrc || video.src, location.origin);
  }

  async function route() {
    if (gain) return true;
    if (!canChange()) return false;
    await wakeAudio();
    // A tap may have started it while this waited, so look at the state.
    if (!context || context.state !== "running") return false;
    // Checked again: the source may have changed while waiting.
    if (gain || !canRouteAudio(video.currentSrc || video.src, location.origin)) return !!gain;
    try {
      const source = context.createMediaElementSource(video);
      gain = context.createGain();
      gain.gain.value = level;
      source.connect(gain).connect(context.destination);
      return true;
    } catch (_) {
      gain = null;
      return false;
    }
  }

  function apply() {
    if (volumeSettable()) {
      video.volume = level;
      return;
    }
    if (gain) gain.gain.value = level;
  }

  // Set the level (0 to 1). On the iPad, lowering it the first time switches
  // the sound over to Web Audio; until that's done nothing changes.
  function set(value) {
    level = Math.min(1, Math.max(0, value));
    apply();
    if (!volumeSettable() && !gain && level < 1) switchOver();
  }

  function switchOver() {
    if (routing) return routing;
    routing = route()
      .then(apply)
      .finally(() => {
        routing = null;
      });
    return routing;
  }

  // After a tap: wake the audio, so the next swipe changes the sound at once.
  function prepare() {
    if (!volumeSettable() && canChange()) wakeAudio();
  }

  // Sound through Web Audio stops if iPadOS pauses the audio context (another
  // app's sound, a call, the app in the background): wake it with the video.
  function keepAwake() {
    if (gain && !video.paused) wakeAudio();
  }
  // A level kept from the last video: put it back once this one plays, if
  // the sound may go through Web Audio (else it plays at the device's volume).
  function restore() {
    keepAwake();
    if (!volumeSettable() && !gain && level < 1) switchOver();
  }
  video.addEventListener("play", keepAwake);
  video.addEventListener("playing", restore);
  document.addEventListener("visibilitychange", keepAwake);

  if (volumeSettable()) apply();

  return {
    get level() {
      return level;
    },
    routed,
    canChange,
    set,
    prepare,
    destroy() {
      video.removeEventListener("play", keepAwake);
      video.removeEventListener("playing", restore);
      document.removeEventListener("visibilitychange", keepAwake);
      if (gain) {
        try {
          gain.disconnect();
        } catch (_) {
          /* ignore */
        }
      }
      gain = null;
    }
  };
}
