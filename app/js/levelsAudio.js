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
// - "Boost quiet audio" (see levelsCore.js) uses the same Web Audio route to
//   make quiet movies louder. It's on by default on the TV only.
import {
  canRouteAudio,
  downmixMatrix,
  BOOST_COMPRESSOR,
  BOOST_LIMITER,
  silenceVerdict,
  SILENT_STARTS_TO_GIVE_UP
} from "./levelsCore.js";

let settable = null;
let context = null;
// Web Audio gave only silence in this app session: don't route again.
let silentThisSession = false;
const SILENT_KEY = "nuvioTouch.webAudioSilentStarts";

function silentStarts() {
  try {
    return Number(localStorage.getItem(SILENT_KEY)) || 0;
  } catch (_) {
    return 0;
  }
}
function setSilentStarts(count) {
  try {
    if (count) localStorage.setItem(SILENT_KEY, String(count));
    else localStorage.removeItem(SILENT_KEY);
  } catch (_) {
    /* ignore */
  }
}

// Does Web Audio stay silent on this device (so the sound must never go
// through it)?
export function webAudioSilent() {
  return silentThisSession || silentStarts() >= SILENT_STARTS_TO_GIVE_UP;
}

function setParams(node, params) {
  for (const [key, value] of Object.entries(params)) node[key].value = value;
}

// The boost chain (see levelsCore.js): fold to stereo with the dialogue at
// full level, lift, compress, limit. Returns its first and last node.
function buildBoost(ctx, level) {
  const nodes = [];
  const make = (node) => (nodes.push(node), node);
  // Brings any source to six channels the standard way (stereo stays L/R,
  // mono becomes the centre) so one fold-down works for all of them.
  const input = make(ctx.createGain());
  input.channelCount = 6;
  input.channelCountMode = "explicit";
  input.channelInterpretation = "speakers";
  const split = make(ctx.createChannelSplitter(6));
  const merge = make(ctx.createChannelMerger(2));
  input.connect(split);
  downmixMatrix(level).forEach((weights, side) => {
    weights.forEach((weight, channel) => {
      if (!weight) return;
      const amount = make(ctx.createGain());
      amount.gain.value = weight;
      split.connect(amount, channel);
      amount.connect(merge, 0, side);
    });
  });
  const lift = make(ctx.createGain());
  lift.gain.value = level.preGain;
  const compressor = make(ctx.createDynamicsCompressor());
  setParams(compressor, BOOST_COMPRESSOR);
  const limiter = make(ctx.createDynamicsCompressor());
  setParams(limiter, BOOST_LIMITER);
  merge.connect(lift).connect(compressor).connect(limiter);
  return { input, output: limiter, nodes };
}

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

// Volume control for one video element. boost: a level from boostLevel()
// (or null), which puts the sound through the boost chain as soon as it
// plays. onSilent: called if the routed sound turns out to be silent; the
// player then reopens the video without Web Audio.
export function createVolume(video, initial = 1, { boost = null, onSilent = null } = {}) {
  let level = Math.min(1, Math.max(0, Number(initial)));
  if (!Number.isFinite(level)) level = 1;
  let gain = null; // set once the sound goes through Web Audio
  let routing = null; // a switch-over under way
  let chain = []; // the boost's nodes, to disconnect at the end
  let watch = null; // the silence check
  let speech = null; // analyser on a mono mix, for automatic subtitle sync
  const routed = () => !!gain;
  const routable = () =>
    !!audioContextClass() &&
    !webAudioSilent() &&
    canRouteAudio(video.currentSrc || video.src, location.origin);

  // Can the level be changed for what's playing now?
  function canChange() {
    if (volumeSettable()) return true;
    if (gain) return true;
    return routable();
  }

  async function route() {
    if (gain) return true;
    if (!routable()) return false;
    await wakeAudio();
    // A tap may have started it while this waited, so look at the state.
    if (!context || context.state !== "running") return false;
    // Checked again: the source may have changed while waiting.
    if (gain || !routable()) return !!gain;
    try {
      const source = context.createMediaElementSource(video);
      const volumeNode = context.createGain();
      volumeNode.gain.value = level;
      if (boost) {
        const built = buildBoost(context, boost);
        chain = built.nodes;
        source.connect(built.input);
        built.output.connect(volumeNode);
      } else {
        source.connect(volumeNode);
      }
      volumeNode.connect(context.destination);
      gain = volumeNode;
      watchForSilence(source);
      listenForSpeech(source);
      return true;
    } catch (_) {
      gain = null;
      chain = [];
      return false;
    }
  }

  // Some TV browsers play the sound where the page can't reach it, so going
  // through Web Audio leaves the video mute. Listen for the first sound.
  function watchForSilence(source) {
    let analyser;
    try {
      analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      chain.push(analyser);
    } catch (_) {
      return;
    }
    const floats = typeof analyser.getFloatTimeDomainData === "function";
    const samples = floats ? new Float32Array(analyser.fftSize) : new Uint8Array(analyser.fftSize);
    let played = 0;
    let lastTime = video.currentTime;
    watch = setInterval(() => {
      const advanced = video.currentTime > lastTime + 0.2;
      lastTime = video.currentTime;
      if (video.paused || video.seeking || !advanced || context.state !== "running") return;
      played += 1;
      let heard = false;
      if (floats) {
        analyser.getFloatTimeDomainData(samples);
        heard = samples.some((v) => v !== 0);
      } else {
        analyser.getByteTimeDomainData(samples);
        heard = samples.some((v) => v !== 128);
      }
      const verdict = silenceVerdict({ heardSound: heard, playedSeconds: played });
      if (verdict === "wait") return;
      stopWatch();
      if (verdict === "ok") {
        setSilentStarts(0);
        return;
      }
      silentThisSession = true;
      setSilentStarts(silentStarts() + 1);
      onSilent?.();
    }, 1000);
  }
  // A mono mix (5.1 folds in with the dialogue channel at full level) for
  // the subtitle sync to measure speech on. Only measured, never heard.
  function listenForSpeech(source) {
    try {
      const mono = context.createGain();
      mono.channelCount = 1;
      mono.channelCountMode = "explicit";
      mono.channelInterpretation = "speakers";
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0;
      source.connect(mono).connect(analyser);
      chain.push(mono, analyser);
      speech = analyser;
    } catch (_) {
      speech = null;
    }
  }

  function stopWatch() {
    clearInterval(watch);
    watch = null;
  }

  function apply() {
    if (gain) {
      // Through Web Audio the level is set there; some browsers would also
      // apply the video's own volume on top.
      if (volumeSettable()) video.volume = 1;
      gain.gain.value = level;
      return;
    }
    if (volumeSettable()) video.volume = level;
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
  // With the boost on, a key press or tap also starts it if the browser
  // wouldn't let it start when the video began.
  function prepare() {
    if (boost && !gain && routable()) {
      wakeAudio().then(() => {
        if (!gain && !video.paused) switchOver();
      });
      return;
    }
    if (!volumeSettable() && canChange()) wakeAudio();
  }

  // Sound through Web Audio stops if iPadOS pauses the audio context (another
  // app's sound, a call, the app in the background): wake it with the video.
  function keepAwake() {
    if (gain && !video.paused) wakeAudio();
  }
  // A level kept from the last video: put it back once this one plays, if
  // the sound may go through Web Audio (else it plays at the device's volume).
  // With the boost on, the sound goes through it as soon as the video plays.
  function restore() {
    keepAwake();
    if (gain) return;
    if (boost || (!volumeSettable() && level < 1)) switchOver();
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
    get boosted() {
      return !!gain && !!boost;
    },
    canChange,
    set,
    prepare,
    // For automatic subtitle sync: the speech analyser once the sound goes
    // through Web Audio (else null), and how long the sound takes from there
    // to the speakers (seconds).
    speechAnalyser() {
      return gain && speech && context && context.state === "running" ? speech : null;
    },
    outputDelay() {
      if (!context) return 0;
      const total = Number(context.outputLatency || 0) + Number(context.baseLatency || 0);
      return Number.isFinite(total) ? Math.min(0.5, Math.max(0, total)) : 0;
    },
    // Put the sound through Web Audio so it can be measured (call from a tap
    // on the iPad). Resolves true once it is.
    listen() {
      if (gain) return Promise.resolve(true);
      return switchOver().then(() => !!gain);
    },
    canListen() {
      return !!gain || routable();
    },
    destroy() {
      video.removeEventListener("play", keepAwake);
      video.removeEventListener("playing", restore);
      document.removeEventListener("visibilitychange", keepAwake);
      stopWatch();
      for (const node of [gain, ...chain]) {
        try {
          node?.disconnect();
        } catch (_) {
          /* ignore */
        }
      }
      gain = null;
      chain = [];
      speech = null;
    }
  };
}
