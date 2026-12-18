import { h, icon, safeHttpUrl, fill, img } from "../dom.js";
import { back } from "../router.js";
import { store } from "../store.js";
import { toast } from "../sheet.js";
import { pref, setPref } from "../prefs.js";
import { fetchSubtitles, fetchMeta, preloadStreams, fetchStreams } from "../addons.js";
import { PAGES } from "../settings/schema.js";
import { seriesEpisodes, episodeContext, isReleased } from "./detail.js";
import { fetchSkipSegments } from "../services/skip.js";
import { runAutoLibrary, createWatchTracker } from "../smart.js";
import {
  createStreamList,
  playability,
  choiceFor,
  mkvToPlayerApp,
  isActionStream,
  orderSources
} from "../streamlist.js";
import { probeStream, describeCodec } from "../mkvprobe.js";
import {
  remuxAvailable,
  openMkv,
  play as playMkv,
  relayed,
  DEFAULT_STREAM_RELAY
} from "../remux.js";
import { listMkvSubtitleTracks } from "../mkvsubs.js";
import {
  activeCues,
  languageName,
  stripSdh,
  parseAnySubtitles,
  decodeSubtitleBytes
} from "../subtitles.js";
import {
  takePlayback,
  externalPlayerLinks,
  copyLink,
  openExternalSheet,
  openStreams,
  startPlayback
} from "./streams.js";
import {
  downloadedFile,
  downloadedSubtitles,
  getDownload,
  downloadFor,
  nextDownloadedAfter,
  offlinePlayback,
  openDownloadSheet,
  replaceDownload,
  savedSkipTimes,
  rememberSkipTimes
} from "../downloads.js";
import { canDownloadUrl } from "../downloadsCore.js";
import { canCast } from "../castCore.js";
import { castAvailable, playOnTv } from "../services/cast.js";
import { createHandoffReporter } from "../services/handoff.js";
import { isFinished, mkvByName, playMethod } from "../playbackCore.js";
import {
  isTvMode,
  keyAction,
  pickNext,
  playerArrow,
  toolToRefocus,
  scrubTarget,
  SCRUB_REPEAT_MS,
  nextPromptAt,
  TV_END_S
} from "../tvCore.js";
import {
  isLevelSwipe,
  levelSide,
  inEdgeZone,
  levelAfterSwipe,
  dimOpacity,
  levelPercent,
  canRouteAudio,
  boostLevel,
  MIN_BRIGHTNESS
} from "../levelsCore.js";
import { createVolume, suspendAudio } from "../levelsAudio.js";
import {
  createSpeechLog,
  speechBandLevel,
  findSubtitleDelay,
  describeDelay,
  delayKey,
  rememberDelay,
  DELAYS_KEY,
  BIN_S as SYNC_BIN_S,
  MIN_HEARD_S as SYNC_MIN_HEARD_S
} from "../subSyncCore.js";

const SAVE_EVERY_MS = 5000;
const HIDE_AFTER_MS = 3500;
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const FITS = [
  { value: "contain", label: "Fit" },
  { value: "cover", label: "Fill" },
  { value: "fill", label: "Stretch" }
];
const SUB_COLORS = PAGES["pb.subs"].rows.find((r) => r.pref === "subs.color").opts.map((o) => o.v);
const SUB_LANG_KEY = "nuvioTouch.subtitleLanguage";
const LAST_PLAYER_KEY = "nuvioTouch.lastPlayer";
const BASE_SUB_PX = 30;
const PAUSE_OVERLAY_MS = 5000;
const NEXT_COUNTDOWN_S = 10;
const HOLD_MS = 450;
const HOLD_RATE = 2;
// Brightness and volume set by swiping stay for the next video, until the
// app is closed.
let keptBrightness = 1;
let keptVolume = 1;

function readJSON(key, fallback) {
  try {
    return { ...fallback, ...(JSON.parse(localStorage.getItem(key) || "null") || {}) };
  } catch (_) {
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {
    /* ignore */
  }
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const s = Math.floor(seconds % 60);
  const m = Math.floor((seconds / 60) % 60);
  const hrs = Math.floor(seconds / 3600);
  const pad = (n) => String(n).padStart(2, "0");
  return hrs ? `${pad(hrs)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function skipButton(forward, onClick) {
  return h(
    "button.player-skip",
    {
      type: "button",
      "aria-label": forward ? "Forward 10 seconds" : "Back 10 seconds",
      onclick: onClick
    },
    h("span.player-skip-icon", { class: forward ? "is-forward" : "" }, icon("replay", 34)),
    h("span.player-skip-num", {}, "10")
  );
}

export function renderPlayer() {
  const playback = takePlayback();
  const root = h("div.screen.screen-player");
  if (playback) playback.url = safeHttpUrl(playback.url);
  if (!playback?.url) {
    queueMicrotask(() => back());
    return { el: root };
  }
  // Playing a download saved on this device (see downloads.js): no internet
  // needed, and no other sources to switch to.
  const offline = !!playback.offlineId;

  const video = h("video.player-video", {
    playsinline: true,
    "webkit-playsinline": true,
    preload: "auto"
  });
  const subtitleText = h("div.player-subtitle", { "aria-live": "off" });
  const scrim = h("div.player-scrim");
  const spinner = h("div.player-buffering", {}, h("span.spinner"));
  const setLoading = (text) => {
    loadingText.textContent = pref("pb.loadingStatus", true) ? text : "";
  };
  const errorBox = h("div.player-error.is-hidden");
  const loadingText = h("div.player-loading-text");
  const speedBadge = h("div.player-speed-badge", {}, `${HOLD_RATE}×`, icon("skipNext", 18));
  const seekBadge = h("div.player-seek-badge");
  // Swipe brightness: a dark layer over the picture (a web app can't change
  // the screen's own brightness). Swipe volume: see levelsAudio.js.
  const dimLayer = h("div.player-dim");
  const levelIcon = h("span.player-level-icon");
  const levelFill = h("div.player-level-fill");
  const levelText = h("div.player-level-text");
  const levelBadge = h(
    "div.player-level",
    { "aria-hidden": "true" },
    levelIcon,
    h("div.player-level-bar", {}, levelFill),
    levelText
  );
  // On the TV the remote's own volume buttons set the sound, so the player
  // stays at full volume there (a swipe kept from the pointer never lowers
  // it). "Boost quiet audio" is on by default on the TV (see levelsCore.js).
  const volume = createVolume(video, isTvMode() ? 1 : keptVolume, {
    boost: boostLevel(pref("pb.audioBoost", "auto"), isTvMode()),
    onSilent: () => {
      // Web Audio is silent on this device: reopen here without it.
      if (closed) return;
      report("audio-boost-silent", {});
      reopenAt(video.currentTime || playback.startAt || 0);
    }
  });
  const ratingBadge = h("div.player-rating-badge");
  const pauseOverlay = h("div.player-pause-overlay");
  const nextCard = h("div.player-next");
  const segmentButton = h("button.player-skip-segment", { type: "button" });
  const panelHost = h("div.player-panel-host");

  // --- Top right: picture-in-picture, lock, back -----------------------------
  const pipSupported =
    document.pictureInPictureEnabled || typeof video.webkitSetPresentationMode === "function";
  // AirPlay (Safari): send the video to an Apple TV or AirPlay TV. The button
  // appears once Safari finds a device on the network.
  video.setAttribute("x-webkit-airplay", "allow");
  const airplayButton =
    typeof video.webkitShowPlaybackTargetPicker === "function"
      ? h(
          "button.player-icon.is-hidden",
          {
            type: "button",
            "aria-label": "AirPlay",
            onclick: () => {
              try {
                video.webkitShowPlaybackTargetPicker();
              } catch (_) {
                toast("AirPlay isn't available right now");
              }
            }
          },
          icon("airplay", 22)
        )
      : null;
  if (airplayButton) {
    video.addEventListener("webkitplaybacktargetavailabilitychanged", (event) =>
      airplayButton.classList.toggle("is-hidden", event.availability !== "available")
    );
    video.addEventListener("webkitcurrentplaybacktargetiswirelesschanged", () => {
      const casting = !!video.webkitCurrentPlaybackTargetIsWireless;
      airplayButton.classList.toggle("is-active", casting);
      root.classList.toggle("is-airplaying", casting);
      if (casting) toast("Playing on AirPlay");
    });
  }
  const topRight = h(
    "div.player-top",
    {},
    h(
      "div.player-pill",
      {},
      airplayButton,
      pipSupported
        ? h(
            "button.player-icon",
            { type: "button", "aria-label": "Picture in picture", onclick: togglePip },
            icon("pip", 22)
          )
        : null,
      h(
        "button.player-icon",
        { type: "button", "aria-label": "Lock controls", onclick: () => setLocked(true) },
        icon("lock", 22)
      )
    ),
    h(
      "button.player-round",
      { type: "button", "aria-label": "Close player", onclick: () => back() },
      icon("arrowBack", 24)
    )
  );

  // --- Centre: -10, play/pause, +10 ------------------------------------------
  const playButton = h("button.player-play", {
    type: "button",
    "aria-label": "Play or pause",
    onclick: togglePlay
  });
  const center = h(
    "div.player-center",
    {},
    skipButton(false, () => seekBy(-10)),
    playButton,
    skipButton(true, () => seekBy(10))
  );

  // --- Bottom: title, ends-at, seek bar, toolbar, time ------------------------
  const endsAt = h("div.player-ends");
  const progressFill = h("div.player-progress-fill");
  const buffered = h("div.player-progress-buffered");
  const thumb = h("div.player-progress-thumb");
  const scrubLabel = h("div.player-scrub-label.is-hidden");
  const progress = h(
    "div.player-progress",
    // On the TV the remote can land on the bar and move along it.
    { role: "slider", "aria-label": "Seek", ...(isTvMode() ? { tabindex: "0" } : {}) },
    h("div.player-progress-track", {}, buffered, progressFill),
    thumb,
    scrubLabel
  );
  const timePill = h("div.player-time-pill");
  let expanded = false;
  const toolbar = h("div.player-toolbar");
  // Season 0 (Specials) is still an episode: test for a season, not a truthy one.
  const isEpisode = playback.season != null && playback.season !== "";
  const subtitleLabel = isEpisode
    ? `S${playback.season} E${playback.episode}${playback.episodeTitle ? ` · ${playback.episodeTitle}` : ""}`
    : playback.year || "";
  const bottom = h(
    "div.player-bottom",
    {},
    h(
      "div.player-info-row",
      {},
      h(
        "div.player-titles",
        {},
        h("div.player-title", {}, playback.name || ""),
        h("div.player-sub", {}, subtitleLabel)
      ),
      endsAt
    ),
    progress,
    h("div.player-toolbar-row", {}, toolbar, timePill)
  );

  const chrome = h("div.player-chrome", {}, topRight, center, bottom);
  const unlockButton = h(
    "button.player-unlock",
    { type: "button", onclick: () => setLocked(false) },
    icon("lock", 20),
    h("span", {}, "Tap to unlock")
  );
  spinner.append(loadingText);
  // Shown when a stream takes too long to start or keeps buffering: ways out
  // instead of an endless spinner.
  const stuckBox = h("div.player-stuck.is-hidden");
  const statusBox = h("div.player-stuck.is-status.is-hidden");
  root.append(
    video,
    subtitleText,
    dimLayer,
    scrim,
    pauseOverlay,
    ratingBadge,
    speedBadge,
    seekBadge,
    levelBadge,
    chrome,
    nextCard,
    segmentButton,
    spinner,
    stuckBox,
    statusBox,
    errorBox,
    unlockButton,
    panelHost
  );

  // --- State ------------------------------------------------------------------
  const saved = store.progressMap()[playback.videoId];
  // Where to start: the point sent with Play on TV, else where it stopped.
  const resumeAt =
    Number(playback.startAt) > 0 ? Number(playback.startAt) : saved?.time > 5 ? saved.time : 0;
  let lastSave = 0;
  let hideTimer = null;
  let locked = false;
  let fitIndex = 0;
  let scrubbing = false;
  let subtitles = [];
  let cues = [];
  let activeSubtitle = null;
  let subtitleChosen = false; // picked (or turned off) once: leave it be
  // Text subtitles built into a streamed MKV: [{ lang, name, forced }]. Only a
  // download can show them (their lines are spread through the whole file).
  let builtInSubs = [];
  let nativeWatch = 0; // timer checking that a built-in track has any lines
  let nativeTrack = null;
  // Subtitle style lives in Settings > Media > Playback > Subtitles. The
  // in-player panel edits the same settings.
  // Subtitle timing: positive shows the lines later, negative earlier. Kept
  // per video and subtitle file (see subSyncCore.js).
  let subDelay = 0;
  let delaySetByHand = false; // you moved it: automatic sync leaves it be
  // Automatic sync: speech levels heard, by video time (see subSyncCore.js).
  const speechLog = createSpeechLog();
  let syncTimer = 0;
  let syncState = "off"; // off | listening | matched | unsure | deaf
  let lastSyncCheck = 0;
  let syncSuggested = null; // a match found while your own timing is kept
  let syncPanelUpdate = null; // redraws the timing status while the panel is open
  let heardUrl = ""; // the file the speech was heard on
  let meta = null; // full series/movie metadata, loaded in the background
  let nextVideo = null;
  let nextShown = false;
  let nextDismissed = false;
  let nextTimer = null;
  let nextLeft = 0; // the iPad countdown's seconds left
  let nextLabel = null;
  let preloaded = false;
  let finished = false;
  let pauseTimer = null;
  let ratingShown = false;

  function renderToolbar() {
    // On the TV a redraw keeps the remote on the same button (by its name).
    const had = toolbar.contains(document.activeElement)
      ? document.activeElement.dataset.tool || null
      : null;
    const tool = (name, label, onClick, active = false) =>
      h(
        "button.player-icon",
        {
          type: "button",
          "aria-label": label,
          "data-tool": name === "back" || name === "chevronRight" ? "more" : name,
          class: active ? "is-active" : "",
          onclick: onClick
        },
        icon(name, 22)
      );
    const items = [
      tool("speed", "Playback speed", openSpeed, video.playbackRate !== 1),
      tool("aspect", "Aspect ratio", cycleFit, fitIndex !== 0),
      tool("cc", "Subtitles", openSubtitlesPanel, Boolean(activeSubtitle)),
      audioTracks().length > 1 ? tool("audio", "Audio", openAudio) : null,
      offline ? null : tool("layers", "Sources", openSources),
      castAvailable() && canCast(playback) ? tool("tv", "Play on TV", sendToTv) : null,
      // No downloads on the TV.
      !offline && !isTvMode() && canDownloadUrl(playback.url)
        ? tool("download", "Download to watch offline", () =>
            openDownloadSheet(playback, { ...playback, stream: playback.stream })
          )
        : null
    ];
    if (expanded) {
      items.push(
        offline
          ? null
          : tool("external", "Open in another player", () => openExternalSheet(playback.url)),
        tool("info", "Playback info", openInfo)
      );
      // On the TV the whole app is already full screen (the TV start screen).
      if (!isTvMode() && (document.fullscreenEnabled || document.webkitFullscreenEnabled))
        items.push(tool("fullscreen", "Full screen", toggleFullscreen));
    }
    items.push(
      tool(
        expanded ? "back" : "chevronRight",
        expanded ? "Fewer controls" : "More controls",
        () => {
          expanded = !expanded;
          renderToolbar();
          wake();
        }
      )
    );
    const buttons = items.filter(Boolean);
    fill(toolbar, ...buttons);
    const again = toolToRefocus(
      had,
      buttons.map((b) => b.dataset.tool)
    );
    if (again) toolbar.querySelector(`[data-tool="${again}"]`)?.focus({ preventScroll: true });
  }

  // Play on TV: the TV starts where the iPad is, and the iPad pauses.
  let casting = false;
  async function sendToTv() {
    if (casting) return;
    casting = true;
    const result = await playOnTv(playback, { startAt: video.currentTime || 0 });
    casting = false;
    if (result.ok) video.pause();
  }

  function applySubtitleStyle() {
    const size = Math.round(BASE_SUB_PX * (Number(pref("subs.size", 100)) / 100));
    const background = Number(pref("subs.bgOpacity", 0)) / 100;
    subtitleText.style.fontSize = `${size}px`;
    subtitleText.style.color = pref("subs.color", "#ffffff");
    subtitleText.style.fontWeight = pref("subs.bold", false) ? "700" : "500";
    subtitleText.style.setProperty("--sub-bg", `rgba(0, 0, 0, ${background})`);
    subtitleText.style.setProperty("--sub-offset", `${Number(pref("subs.offset", 20))}px`);
    subtitleText.classList.toggle("has-bg", background > 0);
    subtitleText.classList.toggle("has-outline", !!pref("subs.outline", true));
    subtitleText.classList.toggle("has-shadow", !!pref("subs.shadow", false));
  }

  // --- Controls visibility ------------------------------------------------------
  function showControls(visible) {
    root.classList.toggle("controls-visible", visible && !locked);
  }

  function wake() {
    if (locked) return;
    if (pauseOverlay.classList.contains("is-on")) schedulePauseOverlay();
    showControls(true);
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (video.paused || scrubbing || panelHost.firstChild) return;
      showControls(false);
      // On a TV, a button left focused on the hidden controls would take the
      // next OK press meant for the video.
      if (isTvMode() && chrome.contains(document.activeElement)) document.activeElement.blur();
    }, HIDE_AFTER_MS);
  }

  function setLocked(value) {
    locked = value;
    root.classList.toggle("is-locked", locked);
    if (locked) {
      showControls(false);
      toast("Controls locked");
    } else {
      wake();
    }
  }

  // --- Swipe brightness and volume --------------------------------------------
  function setBrightness(value) {
    keptBrightness = Math.min(1, Math.max(MIN_BRIGHTNESS, value));
    dimLayer.style.opacity = String(dimOpacity(keptBrightness));
  }
  setBrightness(keptBrightness);

  let levelHideTimer = null;
  function showLevel(kind, value) {
    clearTimeout(levelHideTimer);
    const isVolume = kind === "volume";
    const canChange = !isVolume || volume.canChange();
    levelBadge.classList.toggle("is-right", isVolume);
    levelBadge.classList.toggle("is-note", !canChange);
    fill(
      levelIcon,
      icon(isVolume ? (canChange && value <= 0 ? "volumeOff" : "volume") : "brightness", 22)
    );
    levelFill.style.transform = `scaleY(${canChange ? value : 1})`;
    // iPadOS only lets the app change the sound of videos it reads itself
    // (downloads and repackaged MKVs). Say so rather than doing nothing.
    levelText.textContent = canChange ? levelPercent(value) : "Use the iPad's volume buttons";
    levelBadge.classList.add("is-on");
  }
  function hideLevel(delay = 600) {
    clearTimeout(levelHideTimer);
    levelHideTimer = setTimeout(() => levelBadge.classList.remove("is-on"), delay);
  }

  // --- Gestures: tap toggles controls; double-tap the sides skips 10 s;
  // swipe sideways seeks; swipe up or down changes brightness (left half) or
  // volume (right half); press and hold plays at 2x (each can be turned off).
  let lastTap = 0;
  // { x, y, startTime, mode: null|"seek"|"hold"|"brightness"|"volume", holdTimer }
  let gesture = null;
  let suppressClick = false;
  scrim.addEventListener("pointerdown", (event) => {
    if (locked) return;
    const holdAllowed = pref("pb.holdSpeed", true);
    const box = root.getBoundingClientRect();
    gesture = {
      x: event.clientX,
      y: event.clientY,
      startTime: video.currentTime,
      mode: null,
      holdTimer: null,
      // Swipes from the top or bottom edge are the iPad's own (Control
      // Centre, the Home Screen), so they never change a level.
      // Not on the TV: its remote sets the volume, and a pointer drag there
      // isn't meant as a swipe.
      levelAllowed:
        !isTvMode() &&
        pref("pb.swipeLevels", true) &&
        !inEdgeZone(event.clientY, box.top, box.height),
      side: levelSide(event.clientX, box.left, box.width),
      height: box.height
    };
    if (holdAllowed && !video.paused) {
      gesture.holdTimer = setTimeout(() => {
        if (!gesture || gesture.mode) return;
        gesture.mode = "hold";
        gesture.rate = video.playbackRate;
        video.playbackRate = HOLD_RATE;
        speedBadge.classList.add("is-on");
        showControls(false);
      }, HOLD_MS);
    }
  });
  scrim.addEventListener("pointermove", (event) => {
    if (!gesture || gesture.mode === "hold") return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (
      !gesture.mode &&
      Math.abs(dx) > 24 &&
      Math.abs(dx) > Math.abs(dy) * 1.5 &&
      pref("pb.gestures", true) &&
      Number.isFinite(video.duration)
    ) {
      gesture.mode = "seek";
      clearTimeout(gesture.holdTimer);
    } else if (!gesture.mode && gesture.levelAllowed && isLevelSwipe(dx, dy)) {
      gesture.mode = gesture.side;
      gesture.startLevel = gesture.side === "volume" ? volume.level : keptBrightness;
      // Measured from here, so the level doesn't jump by the start distance.
      gesture.levelY = event.clientY;
      clearTimeout(gesture.holdTimer);
    } else if (!gesture.mode && Math.hypot(dx, dy) > 12) {
      clearTimeout(gesture.holdTimer);
    }
    if (gesture.mode === "brightness" || gesture.mode === "volume") {
      const isVolume = gesture.mode === "volume";
      const value = levelAfterSwipe(
        gesture.startLevel,
        event.clientY - gesture.levelY,
        gesture.height,
        isVolume ? 0 : MIN_BRIGHTNESS
      );
      if (isVolume) {
        if (volume.canChange()) {
          volume.set(value);
          keptVolume = volume.level;
        }
      } else {
        setBrightness(value);
      }
      showLevel(gesture.mode, isVolume ? volume.level : keptBrightness);
    }
    if (gesture.mode === "seek") {
      // A full-width swipe covers 3 minutes, or the whole video if shorter.
      const span = Math.min(180, video.duration);
      const delta = (dx / window.innerWidth) * span;
      gesture.target = Math.max(0, Math.min(video.duration - 0.5, gesture.startTime + delta));
      seekBadge.textContent = `${delta >= 0 ? "+" : "−"}${formatTime(Math.abs(delta))}  ·  ${formatTime(gesture.target)}`;
      seekBadge.classList.add("is-on");
    }
  });
  const endGesture = () => {
    if (!gesture) return;
    clearTimeout(gesture.holdTimer);
    if (gesture.mode === "hold") {
      video.playbackRate = gesture.rate || 1;
      speedBadge.classList.remove("is-on");
      suppressClick = true;
    } else if (gesture.mode === "seek") {
      if (Number.isFinite(gesture.target)) video.currentTime = gesture.target;
      seekBadge.classList.remove("is-on");
      suppressClick = true;
      wake();
    } else if (gesture.mode === "brightness" || gesture.mode === "volume") {
      // Set again on lifting the finger: iPadOS only lets the app's sound
      // control start during a touch, so the first swipe takes effect here.
      if (gesture.mode === "volume" && volume.canChange()) {
        volume.prepare();
        volume.set(volume.level);
      }
      hideLevel(volume.canChange() || gesture.mode !== "volume" ? 600 : 1800);
      suppressClick = true;
    }
    gesture = null;
  };
  scrim.addEventListener("pointerup", endGesture);
  scrim.addEventListener("pointercancel", endGesture);
  scrim.addEventListener("click", (event) => {
    // A tap lets the app's own sound control start, so a volume swipe
    // afterwards changes the sound straight away (iPad only).
    if (pref("pb.swipeLevels", true)) volume.prepare();
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    if (locked) {
      unlockButton.classList.add("is-shown");
      setTimeout(() => unlockButton.classList.remove("is-shown"), 2500);
      return;
    }
    const now = Date.now();
    const third = event.clientX / window.innerWidth;
    if (pref("pb.gestures", true) && now - lastTap < 300 && (third < 0.33 || third > 0.67)) {
      seekBy(third < 0.33 ? -10 : 10);
      lastTap = 0;
      return;
    }
    lastTap = now;
    if (root.classList.contains("controls-visible")) {
      clearTimeout(hideTimer);
      showControls(false);
    } else {
      wake();
    }
  });

  // --- Playback -------------------------------------------------------------------
  function togglePlay() {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
    wake();
  }

  function seekBy(delta) {
    if (!Number.isFinite(video.duration)) return;
    video.currentTime = Math.max(0, Math.min(video.duration - 0.5, video.currentTime + delta));
    wake();
  }

  function syncPlayState() {
    fill(playButton, icon(video.paused ? "play" : "pause", 40));
  }

  function syncTime() {
    const duration = video.duration;
    const current = video.currentTime;
    if (!scrubbing && Number.isFinite(duration) && duration > 0) {
      const ratio = current / duration;
      progressFill.style.transform = `scaleX(${ratio})`;
      thumb.style.left = `${ratio * 100}%`;
    }
    timePill.textContent = `${formatTime(current)} / ${formatTime(duration)}`;
    if (Number.isFinite(duration) && duration > 0) {
      const remaining = (duration - current) / (video.playbackRate || 1);
      const end = new Date(Date.now() + remaining * 1000);
      endsAt.textContent = `Ends at ${end.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    }
    try {
      const end = video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0;
      buffered.style.transform = `scaleX(${Number.isFinite(duration) && duration ? end / duration : 0})`;
    } catch (_) {
      /* ignore */
    }
    renderSubtitle();
  }

  // Debrid add-ons (Comet, Torrentio, ...) sometimes answer with a short
  // status clip instead of the episode ("still downloading", "syncing your
  // library"). Those must never count as watching it.
  // Only when the title's listed runtime is much longer than what arrived,
  // so genuinely short episodes and shorts are never affected.
  const STATUS_CLIP_MAX_S = 240;
  const expectedSeconds = () => {
    const text = String(playback.runtime || meta?.runtime || "");
    const hours = Number(/(\d+)\s*h/i.exec(text)?.[1] || 0);
    const minutes = Number(/(\d+)\s*m/i.exec(text)?.[1] || (/^\d+$/.test(text) ? text : 0));
    return (hours * 60 + minutes) * 60;
  };
  const isStatusClip = () =>
    Number.isFinite(video.duration) &&
    video.duration > 0 &&
    video.duration <= STATUS_CLIP_MAX_S &&
    expectedSeconds() >= Math.max(600, video.duration * 4);

  // Lets the account sync upload Continue Watching now (it otherwise waits
  // up to a minute while something is playing).
  const settleProgress = () => {
    try {
      window.dispatchEvent(new CustomEvent("nuvio:progress-settled"));
    } catch (_) {
      /* ignore */
    }
  };

  function save(force = false) {
    if (!video.duration || !Number.isFinite(video.duration)) return;
    if (isStatusClip()) return;
    const now = Date.now();
    if (!force && now - lastSave < SAVE_EVERY_MS) return;
    lastSave = now;
    if (watchedNow()) {
      if (finished) return;
      finished = true;
      store.removeProgress(playback.videoId);
      const episodic = playback.season != null && Number(playback.episode) > 0;
      store.setWatched(playback.videoId, true, {
        contentId: playback.metaId,
        type: playback.type || "movie",
        season: episodic ? Number(playback.season) : null,
        episode: episodic ? Number(playback.episode) : null,
        title: playback.name || ""
      });
      if (!isEpisode)
        store.setWatched(playback.metaId, true, {
          contentId: playback.metaId,
          type: playback.type || "movie",
          season: null,
          episode: null,
          title: playback.name || ""
        });
      else {
        updateNextUp();
        runAutoLibrary({
          id: playback.metaId,
          name: meta?.name || playback.name,
          poster: meta?.poster || playback.poster,
          background: meta?.background || playback.background,
          logo: meta?.logo || playback.logo,
          year: meta?.year || meta?.releaseInfo || playback.year
        }).catch(() => {});
      }
      return;
    }
    if (video.currentTime < 5) return;
    finished = false;
    const { stream, ...entry } = playback;
    store.setProgress({ ...entry, time: video.currentTime, duration: video.duration });
  }

  // Watched: 95% through, past the Next Episode prompt or into the end credits
  // (so Skip Credits to the next episode ticks this one off).
  function watchedNow() {
    const d = video.duration;
    const credits = skipSegments.find((seg) => seg.kind === "credits");
    return isFinished({
      time: video.currentTime,
      duration: d,
      threshold: isEpisode && nextVideo ? thresholdTime() : Infinity,
      // Only end credits count, in the last quarter.
      creditsStart: credits && credits.start >= d * 0.75 ? credits.start : null
    });
  }

  // --- Seek bar -------------------------------------------------------------------
  function ratioAt(clientX) {
    const box = progress.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - box.left) / box.width));
  }

  function previewScrub(ratio) {
    progressFill.style.transform = `scaleX(${ratio})`;
    thumb.style.left = `${ratio * 100}%`;
    scrubLabel.style.left = `${ratio * 100}%`;
    scrubLabel.textContent = formatTime(ratio * (video.duration || 0));
  }

  progress.addEventListener("pointerdown", (event) => {
    if (!Number.isFinite(video.duration)) return;
    scrubbing = true;
    progress.setPointerCapture?.(event.pointerId);
    progress.classList.add("is-scrubbing");
    scrubLabel.classList.remove("is-hidden");
    previewScrub(ratioAt(event.clientX));
    wake();
  });
  progress.addEventListener("pointermove", (event) => {
    if (scrubbing) previewScrub(ratioAt(event.clientX));
  });
  const endScrub = (event) => {
    if (!scrubbing) return;
    scrubbing = false;
    progress.classList.remove("is-scrubbing");
    scrubLabel.classList.add("is-hidden");
    video.currentTime = ratioAt(event.clientX) * video.duration;
    wake();
  };
  progress.addEventListener("pointerup", endScrub);
  progress.addEventListener("pointercancel", endScrub);

  // --- Scrubbing with the remote (TV) ------------------------------------------------
  // Left and Right preview a spot on the bar instead of seeking at once.
  // Each tap moves 10 s; holding moves on in 10 s, then 30 s, then 1 min
  // steps. The video jumps there once the presses stop, or at once on OK;
  // Back puts it back.
  const SCRUB_SETTLE_MS = 700;
  let remoteScrub = null;
  function scrubBy(dir, held = false) {
    const d = video.duration;
    if (!Number.isFinite(d) || d <= 0) return;
    const now = Date.now();
    const holding = held && remoteScrub && remoteScrub.dir === dir;
    if (holding && now - remoteScrub.stepAt < SCRUB_REPEAT_MS) {
      clearTimeout(remoteScrub.timer);
      remoteScrub.timer = setTimeout(commitScrub, SCRUB_SETTLE_MS);
      return;
    }
    const from = remoteScrub ? remoteScrub.target : video.currentTime;
    const since = holding ? remoteScrub.since : now;
    if (remoteScrub) clearTimeout(remoteScrub.timer);
    const target = scrubTarget(from, dir, now - since, d);
    remoteScrub = {
      dir,
      since,
      stepAt: now,
      target,
      timer: setTimeout(commitScrub, SCRUB_SETTLE_MS)
    };
    scrubbing = true;
    progress.classList.add("is-scrubbing");
    scrubLabel.classList.remove("is-hidden");
    previewScrub(target / d);
    const delta = target - video.currentTime;
    seekBadge.textContent = `${delta >= 0 ? "+" : "−"}${formatTime(Math.abs(delta))}  ·  ${formatTime(target)}`;
    seekBadge.classList.add("is-on");
    wake();
  }
  function endRemoteScrub() {
    if (!remoteScrub) return null;
    clearTimeout(remoteScrub.timer);
    const { target } = remoteScrub;
    remoteScrub = null;
    scrubbing = false;
    progress.classList.remove("is-scrubbing");
    scrubLabel.classList.add("is-hidden");
    seekBadge.classList.remove("is-on");
    return target;
  }
  function commitScrub() {
    const target = endRemoteScrub();
    if (target != null && Number.isFinite(target)) video.currentTime = target;
    syncTime();
  }
  function cancelScrub() {
    endRemoteScrub();
    syncTime();
  }

  // --- Toolbar actions ------------------------------------------------------------
  function cycleFit() {
    fitIndex = (fitIndex + 1) % FITS.length;
    video.style.objectFit = FITS[fitIndex].value;
    toast(FITS[fitIndex].label);
    renderToolbar();
    wake();
  }

  function togglePip() {
    if (document.pictureInPictureElement) {
      document.exitPictureInPicture?.();
    } else if (video.requestPictureInPicture) {
      video.requestPictureInPicture().catch(() => toast("Picture in picture is not available"));
    } else if (video.webkitSetPresentationMode) {
      video.webkitSetPresentationMode(
        video.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture"
      );
    }
  }

  function toggleFullscreen() {
    const active = document.fullscreenElement || document.webkitFullscreenElement;
    if (active) (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
    else (root.requestFullscreen || root.webkitRequestFullscreen)?.call(root);
  }

  // --- Panels ---------------------------------------------------------------------
  // On the TV, closing a panel puts the remote back on the button that opened
  // it (the toolbar may have been redrawn meanwhile, so found by its name).
  let panelOpener = null;
  function closePanel() {
    const hadFocus = panelHost.contains(document.activeElement);
    fill(panelHost);
    root.classList.remove("has-panel");
    wake();
    const opener = panelOpener;
    panelOpener = null;
    if (!isTvMode() || !opener || !(hadFocus || document.activeElement === document.body)) return;
    const again =
      (opener.name && toolbar.querySelector(`[data-tool="${opener.name}"]`)) ||
      (opener.el.isConnected ? opener.el : null);
    again?.focus({ preventScroll: true });
  }

  function openPanel(panel, { side = "right" } = {}) {
    clearTimeout(hideTimer);
    const from = document.activeElement;
    if (from && root.contains(from) && !panelHost.contains(from))
      panelOpener = { el: from, name: from.dataset?.tool || null };
    const shell = h(
      "div.player-panel-backdrop",
      {
        class: `is-${side}`,
        onclick: (event) => {
          if (event.target === shell) closePanel();
        }
      },
      panel
    );
    fill(panelHost, shell);
    root.classList.add("has-panel");
    requestAnimationFrame(() => shell.classList.add("is-open"));
  }

  function panelHeader(title, subtitle) {
    return h(
      "div.player-panel-head",
      {},
      h(
        "div",
        {},
        h("div.player-panel-title", {}, title),
        subtitle ? h("div.player-panel-sub", {}, subtitle) : null
      ),
      h("button.player-panel-close", { type: "button", onclick: closePanel }, "Close")
    );
  }

  function openSpeed() {
    const panel = h(
      "div.player-panel.is-compact",
      {},
      panelHeader("Playback speed"),
      h(
        "div.option-list",
        {},
        SPEEDS.map((speed) =>
          h(
            "button.option",
            {
              type: "button",
              class: video.playbackRate === speed ? "is-selected" : "",
              onclick: () => {
                video.playbackRate = speed;
                renderToolbar();
                closePanel();
              }
            },
            h("span", {}, speed === 1 ? "Normal" : `${speed}×`),
            video.playbackRate === speed ? h("span.option-check", { html: "&#10003;" }) : null
          )
        )
      )
    );
    openPanel(panel);
  }

  function openSources() {
    const list = createStreamList(playback, {
      currentUrl: playback.url,
      onPlay: (choice) => {
        closePanel();
        switchSource(choice);
      },
      onExternal: (url, tryHere, needsPlayer) =>
        openExternalSheet(
          url,
          needsPlayer ? "Safari can't play this file" : "Play with",
          needsPlayer
            ? () => {
                closePanel();
                tryHere();
              }
            : null
        )
    });
    openPanel(h("div.player-panel", {}, panelHeader("Sources", playback.name), list.el));
  }

  function switchSource(choice) {
    if (choice.url === playback.url) return;
    const time = resumePoint();
    const wasPaused = video.paused;
    const rate = video.playbackRate;
    // The new stream too, and no file name left from the old one, so an MKV
    // is spotted and Play on TV sends the right file name.
    Object.assign(playback, {
      url: choice.url,
      streamTitle: choice.streamTitle,
      addonName: choice.addonName,
      bingeGroup: choice.bingeGroup || "",
      stream: choice.stream || undefined,
      filename: choice.stream?.behaviorHints?.filename || ""
    });
    errorBox.classList.add("is-hidden");
    loadSource(playback.url, time);
    video.addEventListener(
      "loadedmetadata",
      () => {
        video.currentTime = time;
        video.playbackRate = rate;
        if (!wasPaused) video.play().catch(() => {});
      },
      { once: true }
    );
    toast("Switching source…");
  }

  function openInfo() {
    let host = "";
    try {
      host = new URL(playback.url).host;
    } catch (_) {
      host = "";
    }
    const ahead = (() => {
      try {
        for (let i = 0; i < video.buffered.length; i += 1) {
          if (
            video.buffered.start(i) <= video.currentTime &&
            video.buffered.end(i) >= video.currentTime
          ) {
            return `${Math.round(video.buffered.end(i) - video.currentTime)} s`;
          }
        }
      } catch (_) {
        /* ignore */
      }
      return "0 s";
    })();
    const rows = [
      ["Title", playback.name],
      ["Add-on", playback.addonName],
      ["Stream", playback.streamTitle],
      ["Resolution", video.videoWidth ? `${video.videoWidth} × ${video.videoHeight}` : "Unknown"],
      // What the TV's browser draws the app at (a 4K file is shown at this).
      [
        "Screen",
        isTvMode()
          ? `${Math.round(window.innerWidth * (window.devicePixelRatio || 1))} × ${Math.round(window.innerHeight * (window.devicePixelRatio || 1))}`
          : ""
      ],
      ["Duration", formatTime(video.duration)],
      ["Buffered ahead", ahead],
      ["Speed", `${video.playbackRate}×`],
      ["Server", host],
      [
        "Playback",
        remux
          ? `MKV, repackaged in the app${viaRelayUsed ? " (through your relay)" : ""}`
          : hls
            ? "HLS, played with hls.js"
            : "Direct"
      ],
      ["Repackager", remux ? "" : remuxNote],
      ["hls.js", hlsNote],
      ["Sound boost", volume.boosted ? "On" : ""],
      ["Tried before", tried.join(" • ")],
      ["Subtitles", activeSubtitle ? activeSubtitle.label : "Off"]
    ].filter(([, value]) => value);
    openPanel(
      h(
        "div.player-modal",
        {},
        panelHeader("Playback Info"),
        h(
          "div.info-table",
          {},
          rows.map(([label, value]) =>
            h("div.info-row", {}, h("span.info-label", {}, label), h("span.info-value", {}, value))
          )
        )
      ),
      { side: "center" }
    );
  }

  // --- Subtitles ------------------------------------------------------------------
  // Subtitles follow the picture frame by frame (timeupdate only fires about
  // four times a second, which made lines appear late).
  let subFrame = 0;
  // "Strip SDH", read once and kept up to date by onPrefChange (not read
  // from storage every frame).
  let stripSdhOn = pref("subs.stripSdh", false);
  function subtitleLoop() {
    cancelAnimationFrame(subFrame);
    const tick = () => {
      renderSubtitle();
      if (!video.paused && activeSubtitle) subFrame = requestAnimationFrame(tick);
    };
    subFrame = requestAnimationFrame(tick);
  }

  function renderSubtitle() {
    let text = "";
    if (activeSubtitle?.kind === "addon") {
      // Overlapping lines (a sign over the dialogue) show together.
      text = activeCues(cues, video.currentTime - subDelay)
        .map((cue) => cue.text)
        .join("\n");
    } else if (activeSubtitle?.kind === "native" && nativeTrack) {
      // Looked up by time (not the track's own active lines) so the timing
      // setting moves these too.
      text = activeCues(nativeCueList(), video.currentTime - subDelay)
        .map((cue) => cue.text)
        .join("\n");
    }
    if (text && stripSdhOn) text = stripSdh(text);
    if (subtitleText.textContent !== text) subtitleText.textContent = text;
    subtitleText.classList.toggle("is-empty", !text);
  }

  // A built-in track's lines as { start, end, text }, rebuilt when more arrive.
  let nativeCache = { track: null, count: -1, list: [] };
  function nativeCueList() {
    const list = nativeTrack?.cues;
    const count = list ? list.length : 0;
    if (nativeCache.track === nativeTrack && nativeCache.count === count) return nativeCache.list;
    const out = [];
    for (let i = 0; i < count; i += 1) {
      const cue = list[i];
      out.push({
        start: cue.startTime,
        end: cue.endTime,
        text: String(cue.text || "").replace(/<[^>]+>/g, "")
      });
    }
    nativeCache = { track: nativeTrack, count, list: out };
    return out;
  }

  // The lines of what's showing now, for the sync: [{ start, end }].
  function timingCues() {
    if (activeSubtitle?.kind === "addon") return cues;
    if (activeSubtitle?.kind === "native") return nativeCueList();
    return [];
  }

  // --- Subtitle timing ----------------------------------------------------------
  function timingKey(entry) {
    return delayKey(playback.videoId, entry ? `${entry.kind}:${entry.id}:${entry.lang}` : "");
  }
  function restoreDelay(entry) {
    const saved = entry ? readJSON(DELAYS_KEY, {})[timingKey(entry)] : null;
    subDelay = saved && Number.isFinite(Number(saved.d)) ? Number(saved.d) : 0;
    delaySetByHand = !!saved && !saved.auto;
    syncSuggested = null;
    syncState = "off";
    lastSyncCheck = 0;
  }
  function saveDelay(auto) {
    if (!activeSubtitle) return;
    writeJSON(
      DELAYS_KEY,
      rememberDelay(readJSON(DELAYS_KEY, {}), timingKey(activeSubtitle), subDelay, auto)
    );
  }
  // Earlier (negative) or later (positive), by hand.
  function nudgeDelay(step) {
    subDelay = Math.max(-60, Math.min(60, Math.round((subDelay + step) * 100) / 100));
    delaySetByHand = true;
    saveDelay(false);
    renderSubtitle();
  }
  function resetDelay() {
    subDelay = 0;
    delaySetByHand = false;
    saveDelay(false);
    syncSuggested = null;
    syncState = "off";
    lastSyncCheck = 0;
    renderSubtitle();
  }

  // Automatic sync: measure the speech every tenth of a second while the
  // video plays with subtitles on, and every 20 seconds see whether the
  // lines match it better at another delay.
  function syncWanted() {
    return pref("subs.autoSync", true) && !!activeSubtitle;
  }
  function startSyncListening() {
    if (syncTimer || closed) return;
    let freq = null;
    syncTimer = setInterval(() => {
      if (closed) return stopSyncListening();
      if (!syncWanted() || video.paused || video.seeking || video.readyState < 3) return;
      const analyser = volume.speechAnalyser();
      if (!analyser) {
        if (syncState !== "deaf" && !volume.canListen()) {
          syncState = "deaf";
          syncPanelUpdate?.();
        }
        return;
      }
      if (!freq || freq.length !== analyser.frequencyBinCount)
        freq = new Float32Array(analyser.frequencyBinCount);
      analyser.getFloatFrequencyData(freq);
      const level = speechBandLevel(freq, analyser.context.sampleRate, analyser.fftSize);
      // What the analyser has now is heard a moment later: time it by then.
      speechLog.add(video.currentTime, level);
      if (syncState === "off" || syncState === "deaf") syncState = "listening";
      const now = Date.now();
      if (now - lastSyncCheck > (syncState === "matched" ? 60000 : 20000)) {
        lastSyncCheck = now;
        runSync(false);
      } else if (syncPanelUpdate && Math.round(speechLog.heardSeconds * 10) % 10 === 0) {
        syncPanelUpdate();
      }
    }, SYNC_BIN_S * 1000);
  }
  function stopSyncListening() {
    clearInterval(syncTimer);
    syncTimer = 0;
  }
  function clearSpeechLog() {
    speechLog.clear();
    lastSyncCheck = 0;
    if (syncState !== "deaf") syncState = activeSubtitle ? "listening" : "off";
  }
  // Checks the match now; applies a confident one unless you set the timing.
  function runSync(fromButton) {
    if (!activeSubtitle) return null;
    const around = video.currentTime;
    const slots = speechLog.slots().filter((s) => Math.abs(s.slot * SYNC_BIN_S - around) <= 240);
    const found = findSubtitleDelay(slots, timingCues());
    if (!found.ok) {
      if (syncState !== "matched" && found.reason !== "listening") syncState = "unsure";
      syncPanelUpdate?.();
      return found;
    }
    const delay = Math.round((found.delay + volume.outputDelay()) * 20) / 20;
    syncState = "matched";
    const allowed = fromButton || !delaySetByHand;
    syncSuggested = allowed ? null : delay;
    if (allowed && Math.abs(delay - subDelay) >= (subDelay === 0 ? 0.2 : 0.35)) {
      subDelay = delay;
      delaySetByHand = false;
      saveDelay(true);
      renderSubtitle();
      toast(`Subtitles synced to the speech (${describeDelay(delay)})`);
      report("subtitle-autosync", { delay, score: found.score, z: found.z });
    }
    syncPanelUpdate?.();
    return found;
  }
  // "Sync now": on the iPad this tap lets the sound be measured.
  function syncNow() {
    delaySetByHand = false;
    volume.listen().then((ok) => {
      if (!ok) syncState = "deaf";
      else {
        if (syncState === "off" || syncState === "deaf") syncState = "listening";
        startSyncListening();
        runSync(true);
      }
      syncPanelUpdate?.();
    });
  }
  function syncStatusText() {
    if (!pref("subs.autoSync", true)) return "Automatic sync is off (Settings > Subtitles).";
    if (syncState === "deaf")
      return "Automatic sync can't hear this source. Use Earlier and Later.";
    if (
      syncState === "matched" &&
      syncSuggested !== null &&
      Math.abs(syncSuggested - subDelay) >= 0.2
    )
      return `You set this timing. The speech suggests ${describeDelay(syncSuggested)}: Sync now uses that.`;
    if (syncState === "matched") return `Synced to the speech: ${describeDelay(subDelay)}.`;
    const heard = Math.floor(speechLog.heardSeconds);
    if (heard < SYNC_MIN_HEARD_S)
      return `Listening to the speech to sync them (${heard} of ${SYNC_MIN_HEARD_S} s played).`;
    return "Still listening: no clear match yet.";
  }

  function preferredLanguages() {
    return [pref("subs.lang", ""), pref("subs.lang2", "")].filter(Boolean).map(languageName);
  }

  function nativeTracks() {
    return [...(video.textTracks || [])].filter(
      (track) => track.kind === "subtitles" || track.kind === "captions"
    );
  }

  // Downloads and parses one add-on subtitle file (SRT, VTT, ASS/SSA, any
  // encoding, gzip). Returns cues, or null when it can't be used.
  async function loadAddonCues(entry) {
    if (entry.text) {
      // Saved with a download: already here, no internet needed.
      const parsed = parseAnySubtitles(entry.text);
      return parsed.length ? parsed : null;
    }
    try {
      const url = safeHttpUrl(entry.url);
      if (!url) return null;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const response = await fetch(url, { signal: controller.signal }).finally(() =>
        clearTimeout(timer)
      );
      if (!response.ok) return null;
      const text = await decodeSubtitleBytes(await response.arrayBuffer(), entry.lang);
      const parsed = parseAnySubtitles(text);
      return parsed.length ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  async function selectSubtitle(entry) {
    subtitleChosen = true;
    if (nativeTrack) nativeTrack.mode = "disabled";
    nativeTrack = null;
    cues = [];
    activeSubtitle = entry;
    restoreDelay(entry);
    if (!entry) {
      renderSubtitle();
      renderToolbar();
      return;
    }
    writeJSON(SUB_LANG_KEY, { lang: entry.lang });
    clearInterval(nativeWatch);
    if (entry.kind === "native") {
      nativeTrack = entry.track;
      nativeTrack.mode = "hidden";
      nativeTrack.oncuechange = renderSubtitle;
      watchNativeTrack(entry);
    } else {
      const loaded = await loadAddonCues(entry);
      if (activeSubtitle !== entry) return; // another choice was made meanwhile
      if (loaded) cues = loaded;
      else {
        // That file failed: quietly try the other ones in the same language.
        const others = subtitleEntries().filter(
          (e) =>
            e.kind === "addon" &&
            e.id !== entry.id &&
            languageName(e.lang) === languageName(entry.lang)
        );
        let fallback = null;
        for (const other of others.slice(0, 4)) {
          const c = await loadAddonCues(other);
          if (activeSubtitle !== entry) return;
          if (c) {
            fallback = other;
            cues = c;
            break;
          }
        }
        if (fallback) activeSubtitle = fallback;
        else {
          toast("Could not load those subtitles");
          activeSubtitle = null;
        }
      }
    }
    renderSubtitle();
    renderToolbar();
    if (activeSubtitle) {
      subtitleLoop();
      if (syncWanted()) startSyncListening();
    }
  }

  // A stream can list a subtitle track that never gets any lines (often an
  // empty "CC" track in an HLS stream). If 30 seconds play without a single
  // line loaded, switch to an add-on file in the same language, if there is
  // one, so the subtitles you turned on actually show.
  function watchNativeTrack(entry) {
    let last = video.currentTime;
    let played = 0;
    nativeWatch = setInterval(() => {
      const track = entry.track;
      if (activeSubtitle !== entry || (track.cues && track.cues.length)) {
        clearInterval(nativeWatch);
        return;
      }
      const now = video.currentTime;
      if (now > last && now - last < 10) played += now - last;
      last = now;
      if (played < 30) return;
      clearInterval(nativeWatch);
      // An unlabelled track ("und") gives no language to match: use the
      // first add-on file in one of your subtitle languages instead.
      const langs = entry.lang === "und" ? preferredLanguages() : [languageName(entry.lang)];
      const addons = subtitleEntries().filter((e) => e.kind === "addon" && !e.forced);
      const swap = langs
        .map((lang) => addons.find((e) => languageName(e.lang) === lang))
        .find(Boolean);
      if (!swap) return;
      toast(`The stream's ${entry.label} subtitles are empty, so I switched to ${swap.source}`);
      selectSubtitle(swap);
    }, 5000);
  }

  function subtitleEntries() {
    const isForced = (text) => /\bforced\b/i.test(String(text || ""));
    const native = nativeTracks().map((track, i) => ({
      kind: "native",
      id: `native-${i}`,
      lang: track.language || "und",
      label: track.label || languageName(track.language),
      source: "Built-in",
      forced: track.kind === "forced" || isForced(track.label),
      track
    }));
    const addon = subtitles.map((sub, i) => ({
      kind: "addon",
      id: `${sub.id || i}`,
      lang: sub.lang || "und",
      label: languageName(sub.lang),
      source: sub.addonName,
      forced: !!sub.forced || isForced(sub.id) || isForced(sub.label),
      url: sub.url,
      text: sub.text
    }));
    const all = [...native, ...addon];
    const wanted = preferredLanguages();
    if (pref("subs.preferredOnly", false) && wanted.length) {
      return all.filter((entry) => wanted.includes(languageName(entry.lang)));
    }
    return all;
  }

  function openSubtitlesPanel() {
    const entries = subtitleEntries();
    const byLang = new Map();
    for (const entry of entries) {
      const key = languageName(entry.lang);
      if (!byLang.has(key)) byLang.set(key, []);
      byLang.get(key).push(entry);
    }
    const languages = [...byLang.keys()].sort((a, b) => a.localeCompare(b));
    let selectedLang = activeSubtitle
      ? languageName(activeSubtitle.lang)
      : languages.includes("English")
        ? "English"
        : languages[0];

    const langCol = h("div.subs-col.subs-langs");
    const listCol = h("div.subs-col.subs-list");
    const styleCol = h("div.subs-col.subs-style");

    function drawLangs() {
      fill(
        langCol,
        h("div.subs-col-title", {}, "Languages"),
        h(
          "button.subs-lang",
          {
            type: "button",
            "data-tvkey": "lang-none",
            class: !activeSubtitle && selectedLang === null ? "is-selected" : "",
            onclick: () => {
              selectedLang = null;
              selectSubtitle(null).then(drawAll);
            }
          },
          h("span", {}, "None")
        ),
        ...languages.map((lang) =>
          h(
            "button.subs-lang",
            {
              type: "button",
              "data-tvkey": `lang-${lang}`,
              class: lang === selectedLang ? "is-selected" : "",
              onclick: () => {
                selectedLang = lang;
                drawAll();
              }
            },
            h("span", {}, lang),
            h("span.subs-count", {}, String(byLang.get(lang).length))
          )
        )
      );
    }

    function drawList() {
      const items = byLang.get(selectedLang) || [];
      fill(
        listCol,
        h("div.subs-col-title", {}, "Subtitles"),
        items.length
          ? items.map((entry) =>
              h(
                "button.subs-item",
                {
                  type: "button",
                  "data-tvkey": `sub-${entry.id}`,
                  class: activeSubtitle?.id === entry.id ? "is-selected" : "",
                  onclick: () => selectSubtitle(entry).then(drawAll)
                },
                h("span.subs-source", {}, entry.source || ""),
                h("span.subs-name", {}, entry.label),
                activeSubtitle?.id === entry.id ? h("span.subs-check", { html: "&#10003;" }) : null
              )
            )
          : h(
              "div.subs-empty",
              {},
              entries.length
                ? "Pick a language"
                : "No subtitles found. Add a subtitles add-on such as OpenSubtitles v3."
            ),
        builtInSubs.length
          ? h(
              "div.subs-empty",
              {},
              `This file also has subtitles built in (${builtInLanguages()}). They show when you download it; while streaming, only your subtitle add-ons can be used.`
            )
          : null
      );
    }

    function stepper(value, onMinus, onPlus, key) {
      return h(
        "div.stepper",
        {},
        h(
          "button.stepper-btn",
          { type: "button", "data-tvkey": `${key}-minus`, onclick: onMinus },
          "−"
        ),
        h("span.stepper-value", {}, value),
        h(
          "button.stepper-btn",
          { type: "button", "data-tvkey": `${key}-plus`, onclick: onPlus },
          "+"
        )
      );
    }

    // Redrawing a column replaces its buttons: keep the remote on the same
    // button (else the next OK lands on another one, like the subtitle
    // you picked, and picking it again set the timing back to zero).
    function keepFocus(draw) {
      const was = document.activeElement;
      const key = was && panelHost.contains(was) ? was.dataset.tvkey : null;
      draw();
      if (!key || (document.activeElement && panelHost.contains(document.activeElement))) return;
      const again = [...panelHost.querySelectorAll("[data-tvkey]")].find(
        (el) => el.dataset.tvkey === key
      );
      if (again) again.focus({ preventScroll: true });
    }

    // Subtitle Timing: Earlier and Later move the lines, in quarter seconds
    // or whole seconds. Kept for this video and this subtitle file.
    function timingControls() {
      const button = (label, key, step, wide) =>
        h(
          `button.timing-btn${wide ? ".is-wide" : ""}`,
          {
            type: "button",
            "data-tvkey": key,
            onclick: () => {
              nudgeDelay(step);
              drawStyle();
            }
          },
          label
        );
      return [
        h("div.subs-label", {}, "Subtitle Timing"),
        h("div.timing-value", { "aria-live": "polite" }, describeDelay(subDelay)),
        h(
          "div.timing-row",
          {},
          button("Earlier", "delay-earlier", -0.25, true),
          button("Later", "delay-later", 0.25, true)
        ),
        h(
          "div.timing-row",
          {},
          button("1 s earlier", "delay-earlier-1", -1),
          button("1 s later", "delay-later-1", 1)
        ),
        h(
          "div.timing-row",
          {},
          h(
            "button.timing-btn",
            {
              type: "button",
              "data-tvkey": "delay-sync",
              disabled: !activeSubtitle || !pref("subs.autoSync", true),
              onclick: () => {
                syncNow();
                drawStyle();
              }
            },
            "Sync now"
          ),
          h(
            "button.timing-btn",
            {
              type: "button",
              "data-tvkey": "delay-reset",
              onclick: () => {
                resetDelay();
                drawStyle();
              }
            },
            "Reset"
          )
        ),
        h(
          "div.timing-note",
          {},
          activeSubtitle ? syncStatusText() : "Turn subtitles on to sync them."
        )
      ];
    }

    function saveStyle(key, value) {
      setPref(key, value);
      applySubtitleStyle();
      drawStyle();
    }

    function drawStyle() {
      const size = Number(pref("subs.size", 100));
      const bold = !!pref("subs.bold", false);
      const currentColor = pref("subs.color", "#ffffff");
      const bgOpacity = Number(pref("subs.bgOpacity", 0));
      keepFocus(() =>
        fill(
          styleCol,
          h("div.subs-col-title", {}, "Timing and style"),
          ...timingControls(),
          h("div.subs-label", {}, "Font Size"),
          stepper(
            `${size}%`,
            () => saveStyle("subs.size", Math.max(60, size - 5)),
            () => saveStyle("subs.size", Math.min(160, size + 5)),
            "size"
          ),
          h("div.subs-label", {}, "Bold"),
          h(
            "button.subs-toggle",
            {
              type: "button",
              "data-tvkey": "bold",
              class: bold ? "is-on" : "",
              onclick: () => saveStyle("subs.bold", !bold)
            },
            bold ? "On" : "Off"
          ),
          h("div.subs-label", {}, "Color"),
          h(
            "div.swatches",
            {},
            SUB_COLORS.map((color) =>
              h("button.swatch", {
                type: "button",
                "aria-label": color,
                "data-tvkey": `color-${color}`,
                class: currentColor === color ? "is-selected" : "",
                style: { background: color },
                onclick: () => saveStyle("subs.color", color)
              })
            )
          ),
          h("div.subs-label", {}, "Background"),
          stepper(
            `${bgOpacity}%`,
            () => saveStyle("subs.bgOpacity", Math.max(0, bgOpacity - 25)),
            () => saveStyle("subs.bgOpacity", Math.min(100, bgOpacity + 25)),
            "bg"
          )
        )
      );
    }

    function drawAll() {
      keepFocus(() => {
        drawLangs();
        drawList();
        drawStyle();
      });
    }
    // The sync's progress shows while the panel is open.
    syncPanelUpdate = () => {
      if (!styleCol.isConnected) {
        syncPanelUpdate = null;
        return;
      }
      const note = styleCol.querySelector(".timing-note");
      const value = styleCol.querySelector(".timing-value");
      if (note)
        note.textContent = activeSubtitle ? syncStatusText() : "Turn subtitles on to sync them.";
      if (value) value.textContent = describeDelay(subDelay);
    };

    drawAll();
    openPanel(
      h(
        "div.subs-panel",
        {},
        h(
          "div.subs-head",
          {},
          h("h2.subs-title", {}, "Subtitles"),
          h("button.player-panel-close", { type: "button", onclick: closePanel }, "Done")
        ),
        h("div.subs-columns", {}, langCol, listCol, styleCol)
      ),
      { side: "full" }
    );
  }

  function builtInLanguages() {
    return [...new Set(builtInSubs.map((t) => languageName(t.lang)))].join(", ");
  }

  // Reads which text subtitles a streamed MKV has built in (a small read of
  // the start of the file). If none of your subtitle add-ons has your
  // language but the file does, says so once.
  async function noteBuiltInSubtitles(url, seq) {
    builtInSubs = [];
    let size = 0;
    const readAt = async (pos, length) => {
      const end = pos + Math.min(length, 256 * 1024) - 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(url, {
          headers: { Range: `bytes=${pos}-${end}` },
          signal: controller.signal
        });
        // A server that ignores Range would send the whole file: stop it.
        if (response.status !== 206) {
          controller.abort();
          throw new Error("no range support");
        }
        const total = Number(/\/(\d+)$/.exec(response.headers.get("Content-Range") || "")?.[1]);
        if (total > 0) size = total;
        return new Uint8Array(await response.arrayBuffer());
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      await readAt(0, 1); // learns the file's size
      if (!size) return;
      const list = await listMkvSubtitleTracks(readAt, size);
      if (seq !== loadSeq) return;
      builtInSubs = list;
    } catch (_) {
      return;
    }
    const wanted = preferredLanguages();
    const builtInWanted = builtInSubs.find(
      (t) => !t.forced && wanted.includes(languageName(t.lang))
    );
    if (!builtInWanted || activeSubtitle) return;
    const lang = languageName(builtInWanted.lang);
    if (subtitleEntries().some((e) => languageName(e.lang) === lang)) return;
    toast(`${lang} subtitles are built into this file. They show when you download it.`);
  }

  async function loadSubtitles() {
    // A download brings its own saved subtitles; add-on ones are added when
    // there's internet. The saved ones are ready straight away, so with no internet they show
    // without waiting for the add-ons to fail.
    const saved = playback.offlineId ? await downloadedSubtitles(playback.offlineId) : [];
    subtitles = saved;
    if (saved.length) pickStartSubtitle();
    try {
      subtitles = [...saved, ...(await fetchSubtitles(playback.type, playback.videoId))];
    } catch (_) {
      subtitles = saved;
    }
    pickStartSubtitle();
  }

  // Turns on subtitles in your language, if any and none are on yet.
  function pickStartSubtitle() {
    if (activeSubtitle || subtitleChosen) return;
    const entries = subtitleEntries();
    const wanted = preferredLanguages();
    if (!wanted.length) {
      const last = readJSON(SUB_LANG_KEY, { lang: "" }).lang;
      if (last) wanted.push(languageName(last));
    }
    // "Use Forced Subtitles": when the audio is already in your subtitle
    // language, only show forced (signs and foreign dialogue) subtitles.
    if (pref("subs.forced", false) && wanted[0] && audioLanguage() === wanted[0]) {
      const forced = entries.find((e) => e.forced && languageName(e.lang) === wanted[0]);
      if (forced) selectSubtitle(forced);
      return;
    }
    for (const lang of wanted) {
      const match = entries.find((e) => !e.forced && languageName(e.lang) === lang);
      if (match) {
        selectSubtitle(match);
        return;
      }
    }
  }

  // --- Audio tracks (Safari exposes them for HLS and MP4) ------------------------
  function audioTracks() {
    // Repackaged MKV: its own audio tracks (Safari sees only the chosen one).
    if (remux)
      return remux.audioTracks
        .filter((t) => t.playable)
        .map((t) => ({
          remuxId: t.id,
          language: t.language,
          label: [t.name || (t.language ? languageName(t.language) : ""), t.codec]
            .filter(Boolean)
            .join(" · "),
          enabled: t.selected
        }));
    return video.audioTracks ? [...video.audioTracks] : [];
  }

  function audioLanguage() {
    const active = audioTracks().find((t) => t.enabled);
    return active?.language ? languageName(active.language) : "";
  }

  function selectAudio(track) {
    if (remux && track.remuxId != null) {
      if (!track.enabled) remux.setAudio(track.remuxId).then(renderToolbar, () => {});
      return;
    }
    for (const t of audioTracks()) t.enabled = t === track;
    renderToolbar();
  }

  function applyAudioPreference() {
    if (remux) return; // chosen when the MKV was opened
    const tracks = audioTracks();
    if (tracks.length < 2) return;
    for (const lang of [pref("pb.audioLang", ""), pref("pb.audioLang2", "")].filter(Boolean)) {
      const match = tracks.find(
        (t) => t.language && languageName(t.language) === languageName(lang)
      );
      if (match) {
        selectAudio(match);
        return;
      }
    }
  }

  function openAudio() {
    const tracks = audioTracks();
    openPanel(
      h(
        "div.player-panel.is-compact",
        {},
        panelHeader("Audio"),
        h(
          "div.option-list",
          {},
          tracks.map((track, i) =>
            h(
              "button.option",
              {
                type: "button",
                class: track.enabled ? "is-selected" : "",
                onclick: () => {
                  selectAudio(track);
                  closePanel();
                }
              },
              h(
                "span",
                {},
                track.label || (track.language ? languageName(track.language) : `Track ${i + 1}`)
              ),
              track.enabled ? h("span.option-check", { html: "&#10003;" }) : null
            )
          )
        )
      )
    );
  }

  // --- Next episode -----------------------------------------------------------------
  // With no internet, the next episode is the next one downloaded.
  function offlineNext() {
    if (!offline || playback.type !== "series") return;
    const next = nextDownloadedAfter(getDownload(playback.offlineId) || playback);
    if (!next) return;
    nextVideo = {
      id: next.videoId,
      season: Number(next.season),
      episode: Number(next.episode),
      title: next.episodeTitle,
      thumbnail: next.thumbnail
    };
    updateSession();
  }

  // The internet went while playing a download: Next Episode offers the
  // next downloaded one instead of one that would need streaming.
  function onOffline() {
    if (!offline || nextShown || !nextVideo || downloadFor(nextVideo.id)) return;
    nextVideo = null;
    offlineNext();
    updateSession();
  }
  window.addEventListener("offline", onOffline);

  async function loadMeta() {
    if (!playback.metaId) {
      loadSkipSegments();
      return;
    }
    try {
      meta = await fetchMeta(playback.type, playback.metaId);
    } catch (_) {
      meta = null;
    }
    if (!meta) {
      offlineNext();
      loadSkipSegments();
      return;
    }
    if (!playback.description && meta.description && !isEpisode)
      playback.description = meta.description;
    if (playback.type === "series") {
      const episodes = seriesEpisodes(meta).filter((v) => v.season > 0);
      const i = episodes.findIndex((v) => v.id === playback.videoId);
      nextVideo = i >= 0 ? episodes[i + 1] || null : null;
      if (nextVideo && !isReleased(nextVideo)) nextVideo = null;
      absoluteEpisode = i >= 0 ? i + 1 : 0;
      // A download with no internet: only offer an episode that's saved
      // here too (the show's details can still be in memory from earlier).
      if (offline && navigator.onLine === false && nextVideo && !downloadFor(nextVideo.id)) {
        nextVideo = null;
        offlineNext();
      }
    }
    updateSession();
    if (video.readyState >= 1) showStatusNote();
    loadSkipSegments();
  }

  // --- Skip intro / recap / credits ------------------------------------------------
  let absoluteEpisode = 0;
  // A download carries its own times (saved when it was downloaded), so
  // Skip Intro works at once, with or without internet.
  let skipSegments = offline ? savedSkipTimes(playback.offlineId) : [];
  let shownSegment = null;
  const skippedAuto = new Set();
  const SKIP_LABELS = {
    intro: "Skip Intro",
    recap: "Skip Recap",
    credits: "Skip Credits",
    preview: "Skip Preview"
  };
  // Credits and the preview after them lead to the next episode.
  // On the TV a skip never starts the next episode (credits data can start
  // early): it skips to the end of the segment, and the episode plays out.
  const leadsToNext = (seg) =>
    !isTvMode() &&
    (seg.kind === "credits" || seg.kind === "preview") &&
    nextVideo &&
    !nextDismissed;

  async function loadSkipSegments() {
    const forVideo = playback.videoId;
    if (offline && navigator.onLine === false) return; // the saved times stand
    const list = await fetchSkipSegments(playback, { absoluteEpisode }).catch(() => []);
    if (forVideo !== playback.videoId) return;
    if (!offline) {
      skipSegments = list;
      return;
    }
    // Online with a download: newer times replace the saved ones (and are
    // kept for next time); a failed lookup leaves the saved ones in place.
    if (list.length) {
      skipSegments = list;
      rememberSkipTimes(playback.offlineId, list);
    }
  }

  function skipSegment(seg) {
    // Credits with a next episode: go straight to it, like the native app.
    if (leadsToNext(seg)) {
      playNext();
      return;
    }
    const end = Math.min(seg.end, Number.isFinite(video.duration) ? video.duration - 0.5 : seg.end);
    if (!Number.isFinite(end)) return;
    video.currentTime = end;
    hideSkip();
  }

  function hideSkip() {
    shownSegment = null;
    if (document.activeElement === segmentButton) {
      // The Next Episode card took over from the credits skip: OK plays the
      // next episode. Otherwise gone from the screen: OK pauses and plays.
      const play = nextCard.classList.contains("is-on")
        ? nextCard.querySelector(".player-next-play")
        : null;
      if (play && isTvMode()) play.focus({ preventScroll: true });
      else segmentButton.blur();
    }
    segmentButton.classList.remove("is-on");
  }

  // On the TV the skip button, and the Next Episode card's Play, take the
  // remote's focus when they show, so OK skips or plays at once. Not while a
  // panel, an error or another button the viewer moved to has the focus.
  function focusOnTv(target) {
    if (!target || !isTvMode() || panelHost.firstChild) return;
    if (!errorBox.classList.contains("is-hidden")) return;
    const el = document.activeElement;
    const busy =
      el &&
      el !== document.body &&
      el !== segmentButton &&
      !nextCard.contains(el) &&
      root.contains(el) &&
      root.classList.contains("controls-visible");
    if (!busy) target.focus({ preventScroll: true });
  }
  const focusSkipOnTv = () => focusOnTv(segmentButton);

  function checkSkip() {
    if (!skipSegments.length || isStatusClip()) return;
    const t = video.currentTime;
    let seg = skipSegments.find((s) => t >= s.start && t < s.end - 0.5);
    // The Next Episode card already covers the credits.
    if (
      (seg?.kind === "credits" || seg?.kind === "preview") &&
      nextCard.classList.contains("is-on")
    )
      seg = null;
    if (!seg) {
      if (shownSegment) hideSkip();
      return;
    }
    const key = `${seg.kind}:${seg.start}`;
    if (pref("pb.autoSkip", false) && !skippedAuto.has(key)) {
      skippedAuto.add(key);
      toast(SKIP_LABELS[seg.kind].replace("Skip", "Skipped"));
      skipSegment(seg);
      return;
    }
    if (shownSegment === seg) return;
    shownSegment = seg;
    fill(
      segmentButton,
      h("span", {}, leadsToNext(seg) ? "Next Episode" : SKIP_LABELS[seg.kind]),
      icon("skipNext", 20)
    );
    segmentButton.onclick = (event) => {
      event.stopPropagation();
      skipSegment(seg);
    };
    segmentButton.classList.add("is-on");
    // After Back put the Next Episode card away, Skip Credits shows but
    // doesn't take OK from pause and play.
    if (!(nextDismissed && (seg.kind === "credits" || seg.kind === "preview"))) focusSkipOnTv();
  }

  // Next Up after finishing an episode: the episode after the furthest one
  // watched, or after this one when "Next Up From Furthest Episode" is off.
  function updateNextUp() {
    if (!meta) return;
    const episodes = seriesEpisodes(meta).filter((v) => v.season > 0);
    let index = episodes.findIndex((v) => v.id === playback.videoId);
    if (pref("cw.furthest", true)) {
      const watched = store.watchedSet();
      episodes.forEach((v, i) => {
        if (watched.has(v.id) && i > index) index = i;
      });
    }
    const upNext = index >= 0 ? episodes[index + 1] : null;
    if (!upNext) {
      store.setNextUp(playback.metaId, null);
      return;
    }
    store.setNextUp(playback.metaId, {
      ...episodeContext(meta, upNext),
      released: upNext.released || upNext.firstAired || ""
    });
  }

  // When the Next Episode prompt appears (seconds into the video).
  function thresholdTime() {
    const d = video.duration;
    if (!Number.isFinite(d) || d <= 0) return Infinity;
    if (pref("pb.threshMode", "pct") === "min")
      return Math.max(0, d - Number(pref("pb.threshMin", 2)) * 60);
    return d * (Number(pref("pb.threshPct", 95)) / 100);
  }

  function playNext() {
    if (!nextVideo) return;
    // Downloaded already: play it from this device.
    const saved = downloadFor(nextVideo.id);
    if (saved) {
      clearInterval(nextTimer);
      save(true);
      startPlayback(offlinePlayback(saved), { replace: true });
      return;
    }
    // No internet and not downloaded: go on to the next episode that is
    // downloaded, or say there isn't one.
    if (navigator.onLine === false) {
      const later = nextDownloadedAfter(getDownload(playback.offlineId) || playback);
      if (later) {
        clearInterval(nextTimer);
        save(true);
        startPlayback(offlinePlayback(later), { replace: true });
        return;
      }
      toast("The next episode isn't downloaded.");
      hideNextCard();
      return;
    }
    if (!meta) return;
    clearInterval(nextTimer);
    save(true);
    const context = {
      ...episodeContext(meta, nextVideo),
      bingeGroup: pref("pb.binge", true) ? playback.bingeGroup || "" : ""
    };
    openStreams(context, { replace: true });
  }

  function hideNextCard() {
    nextDismissed = true;
    clearInterval(nextTimer);
    if (nextCard.contains(document.activeElement)) document.activeElement.blur();
    nextCard.classList.remove("is-on");
  }

  // When the Next Episode card shows: on the TV only at the real end
  // credits or in the last 20 s; on the iPad the viewer's own setting.
  function promptAt() {
    const credits = skipSegments.find((seg) => seg.kind === "credits");
    return nextPromptAt({
      duration: video.duration,
      threshold: thresholdTime(),
      creditsStart: credits ? credits.start : null,
      tv: isTvMode()
    });
  }

  // On the TV the card never plays the next episode early: it counts down
  // the last 20 s and the next one starts when this one really ends.
  function tvNextLabel() {
    const left = Math.ceil((video.duration || 0) - video.currentTime);
    return pref("pb.autoNext", true) && left <= TV_END_S ? `Next episode in ${left}` : "Up next";
  }

  // Seeking back before the card's time puts it away (it comes back at the
  // end); seeking while it shows starts the countdown again.
  function onSeekForNext() {
    if (!isTvMode() || !nextShown || nextDismissed) return;
    if (video.currentTime < promptAt() - 1) {
      nextShown = false;
      clearInterval(nextTimer);
      if (nextCard.contains(document.activeElement)) document.activeElement.blur();
      nextCard.classList.remove("is-on");
      return;
    }
    nextLeft = NEXT_COUNTDOWN_S;
    if (nextLabel && !isTvMode() && pref("pb.autoNext", true))
      nextLabel.textContent = `Next episode in ${nextLeft}`;
  }

  // On the TV the next episode waits for "ended". Some streams say they run
  // a little longer than they do and stop just short: if the video stalls
  // in its last 2 s for 3 s, count it as ended.
  let endStall = null;
  function endStallCheck() {
    clearTimeout(endStall);
    if (!isTvMode() || !nextVideo || nextDismissed || !pref("pb.autoNext", true)) return;
    const d = video.duration;
    if (!Number.isFinite(d) || d - video.currentTime > 2) return;
    const at = video.currentTime;
    endStall = setTimeout(() => {
      if (closed || nextDismissed || Math.abs(video.currentTime - at) > 0.3) return;
      playNext();
    }, 3000);
  }

  function checkNext() {
    if (!nextVideo || nextDismissed) return;
    if (nextShown && isTvMode() && nextLabel) {
      const text = tvNextLabel();
      if (nextLabel.textContent !== text) nextLabel.textContent = text;
    }
    const at = promptAt();
    // Start looking for sources a minute before the prompt.
    if (
      !preloaded &&
      pref("pb.preload", false) &&
      !downloadFor(nextVideo.id) &&
      video.currentTime >= at - 60
    ) {
      preloaded = true;
      preloadStreams(playback.type, nextVideo.id);
    }
    if (nextShown || video.currentTime < at) return;
    nextShown = true;
    const tv = isTvMode();
    const auto = pref("pb.autoNext", true);
    nextLeft = NEXT_COUNTDOWN_S;
    const label = h(
      "span.player-next-count",
      {},
      tv ? tvNextLabel() : auto ? `Next episode in ${nextLeft}` : "Next episode"
    );
    nextLabel = label;
    fill(
      nextCard,
      nextVideo.thumbnail ? img(nextVideo.thumbnail, "player-next-img", "") : null,
      h(
        "div.player-next-copy",
        {},
        label,
        h(
          "span.player-next-title",
          {},
          `S${nextVideo.season} E${nextVideo.episode} · ${nextVideo.title || nextVideo.name || ""}`
        )
      ),
      h("button.player-next-play", { type: "button", onclick: playNext }, icon("play", 20), "Play"),
      h(
        "button.player-next-close",
        { type: "button", "aria-label": "Dismiss", onclick: hideNextCard },
        icon("close", 18)
      )
    );
    nextCard.classList.add("is-on");
    focusOnTv(nextCard.querySelector(".player-next-play"));
    // The TV plays the next episode on "ended" instead.
    if (auto && !tv) {
      clearInterval(nextTimer);
      nextTimer = setInterval(() => {
        if (video.paused) return;
        nextLeft -= 1;
        label.textContent = `Next episode in ${nextLeft}`;
        if (nextLeft <= 0) playNext();
      }, 1000);
    }
  }

  // --- Pause overlay and content rating -------------------------------------------
  function schedulePauseOverlay() {
    clearTimeout(pauseTimer);
    pauseOverlay.classList.remove("is-on");
    if (!video.paused || !pref("pb.pauseOverlay", true)) return;
    pauseTimer = setTimeout(() => {
      if (!video.paused || panelHost.firstChild) return;
      const logo = playback.logo ? img(playback.logo, "player-pause-logo", playback.name) : null;
      fill(
        pauseOverlay,
        h("div.player-pause-kicker", {}, "You're watching"),
        logo || h("div.player-pause-title", {}, playback.name),
        subtitleLabel ? h("div.player-pause-sub", {}, subtitleLabel) : null,
        playback.description && !isEpisode
          ? h("p.player-pause-text", {}, playback.description)
          : null
      );
      logo?.addEventListener(
        "error",
        () => logo.replaceWith(h("div.player-pause-title", {}, playback.name)),
        { once: true }
      );
      showControls(false);
      pauseOverlay.classList.add("is-on");
    }, PAUSE_OVERLAY_MS);
  }

  function showRating() {
    if (ratingShown || !pref("pb.parental", true) || !playback.certification) return;
    ratingShown = true;
    fill(
      ratingBadge,
      h("span.player-rating-label", {}, "Rated"),
      h("span.player-rating-value", {}, playback.certification)
    );
    ratingBadge.classList.add("is-on");
    setTimeout(() => ratingBadge.classList.remove("is-on"), 6000);
  }

  // --- Video events ---------------------------------------------------------------
  let resumed = false;
  video.addEventListener("loadedmetadata", () => {
    setLoading("Loading video…");
    // Resume where this movie or episode stopped, whichever source played it.
    if (!resumed && resumeAt > 0 && resumeAt < video.duration - 10) {
      video.currentTime = resumeAt;
    }
    resumed = true;
    applyAudioPreference();
    renderToolbar();
    syncTime();
  });
  // Watch time for the Stats screen (kept on this device).
  const watchTracker = createWatchTracker(() => ({
    metaId: playback.metaId || playback.videoId,
    name: meta?.name || playback.name,
    type: playback.type || meta?.type,
    poster: meta?.poster || playback.poster,
    year: meta?.year || meta?.releaseInfo || playback.year,
    genres: meta?.genres || meta?.genre || []
  }));
  // Continue here: tell the other devices where this is, so one can take
  // over. When one does, pause and close here.
  const handoff = createHandoffReporter(playback, {
    onHandedTo: (name) => {
      if (closed) return;
      video.pause();
      save(true);
      toast(`Continuing on your ${name}`);
      back();
    }
  });
  const reportHandoff = (force) => {
    if (closed || isStatusClip() || video.readyState < 1 || !(video.currentTime > 0)) return;
    handoff.report(
      { position: video.currentTime, duration: video.duration, playing: !video.paused },
      force
    );
  };
  // A paused video sends no timeupdate: keep the record fresh anyway.
  const handoffTimer = setInterval(() => reportHandoff(false), 15000);
  video.addEventListener("timeupdate", () => {
    reportHandoff(false);
    watchTracker.tick(video.currentTime, !video.paused && !isStatusClip());
    syncTime();
    save(false);
    checkNext();
    checkSkip();
  });
  video.addEventListener("progress", syncTime);
  // After a seek, say where at once, so a takeover starts at the new spot.
  video.addEventListener("seeked", () => {
    reportHandoff(true);
    onSeekForNext();
  });
  video.addEventListener("play", () => {
    reportHandoff(false);
    syncPlayState();
    subtitleLoop();
    schedulePauseOverlay();
    wake();
  });
  video.addEventListener("pause", () => {
    reportHandoff(false);
    watchTracker.pause();
    syncPlayState();
    save(true);
    settleProgress();
    schedulePauseOverlay();
    wake();
  });
  video.addEventListener("ended", () => {
    watchTracker.pause();
    save(true);
    if (isStatusClip()) return;
    if (nextVideo && !nextDismissed && pref("pb.autoNext", true)) playNext();
  });
  video.addEventListener("waiting", () => {
    setLoading("Buffering…");
    spinner.classList.add("is-on");
    endStallCheck();
  });
  video.addEventListener("playing", () => {
    spinner.classList.remove("is-on");
    showRating();
  });
  video.addEventListener("canplay", () => spinner.classList.remove("is-on"));
  video.addEventListener("ratechange", syncTime);
  // A source that won't play: quietly try the next one Safari can play
  // (up to three), before showing the error.
  const triedUrls = new Set([playback.url]);
  let fallbacks = 0;
  // The episode's sources, asked for once and kept: each fallback used to
  // ask every add-on again and wait for the slowest one. A slow start also
  // asks early (see watchStart), so the next source is ready when needed.
  let sourceGroups = null;
  function sourceList() {
    if (offline) return Promise.resolve([]);
    if (!sourceGroups) {
      const groups = [];
      sourceGroups = fetchStreams(playback.type, playback.videoId, (g) => groups.push(g))
        .catch(() => {})
        .then(() => groups);
    }
    return sourceGroups;
  }
  async function tryNextSource() {
    if (fallbacks >= 3) return false;
    fallbacks += 1;
    spinner.classList.add("is-on");
    setLoading("That source didn't play. Trying another…");
    const groups = [...(await sourceList())];
    const order = (g) => (g.addon.manifest?.name === playback.addonName ? 0 : 1);
    // Next untried source: MP4/HLS first (most likely to play), then other
    // MKVs (unless MKVs are set to open in a player app).
    let candidates = groups
      .sort((a, b) => order(a) - order(b))
      .flatMap((g) => g.streams.map((stream) => ({ stream, addon: g.addon })))
      .filter(
        ({ stream }) =>
          safeHttpUrl(stream.url) &&
          !isActionStream(stream) &&
          !triedUrls.has(safeHttpUrl(stream.url))
      );
    const isMkv = ({ stream }) => playability(stream) === "external";
    // This device's order: its resolution, smaller well-seeded files first,
    // and on the TV Dolby Vision and AV1 last (orderSources).
    candidates = orderSources(candidates);
    const next =
      candidates.find((c) => !isMkv(c)) ||
      (mkvToPlayerApp() ? null : candidates.find(isMkv)) ||
      null;
    if (!next) return false;
    const choice = choiceFor(next);
    triedUrls.add(choice.url);
    toast(`Trying ${choice.addonName}: ${choice.streamTitle}`.slice(0, 90));
    switchSource(choice);
    video.play().catch(() => {});
    return true;
  }

  // --- Streams that won't start ----------------------------------------------------
  // Safari reports most unplayable files with an error, but some (often MKVs
  // behind a debrid redirect) just load forever. So: after a few seconds offer
  // a way out, and if nothing has started a little later, treat it as failed.
  const HINT_AFTER_MS = 9000;
  const GIVE_UP_AFTER_MS = 25000;
  const STALL_HINT_MS = 15000;
  let hintTimer = null;
  let giveUpTimer = null;
  let stallTimer = null;
  let failing = false;
  const started = () => video.readyState >= 1; // HAVE_METADATA

  function stuckActions(text) {
    if (offline) {
      fill(stuckBox, h("div.player-stuck-text", {}, text));
      stuckBox.classList.remove("is-hidden");
      return;
    }
    fill(
      stuckBox,
      h("div.player-stuck-text", {}, text),
      h(
        "div.player-stuck-actions",
        {},
        externalPlayerLinks(playback.url)
          .slice(0, 1)
          .map((link) => h("a.pill-button", { href: link.href }, link.label)),
        h(
          "button.pill-button.is-ghost",
          {
            type: "button",
            onclick: () => {
              hideStuck();
              openSources();
            }
          },
          "Other sources"
        ),
        h(
          "button.pill-button.is-ghost",
          { type: "button", onclick: () => copyLink(playback.url) },
          "Copy link"
        )
      )
    );
    stuckBox.classList.remove("is-hidden");
  }
  function hideStuck() {
    stuckBox.classList.add("is-hidden");
  }
  function clearWatch() {
    clearTimeout(hintTimer);
    clearTimeout(giveUpTimer);
    clearTimeout(stallTimer);
  }

  function watchStart({ deadline = GIVE_UP_AFTER_MS, reason } = {}) {
    clearWatch();
    hideStuck();
    failing = false;
    const url = playback.url;
    hintTimer = setTimeout(() => {
      if (closed || started() || url !== playback.url) return;
      sourceList(); // have the other sources ready in case this one fails
      setLoading("Still connecting…");
      stuckActions("This stream is taking a while to start.");
    }, HINT_AFTER_MS);
    giveUpTimer = setTimeout(() => {
      if (closed || started() || url !== playback.url) return;
      cantPlay(
        reason ||
          `It didn't start after ${Math.round(deadline / 1000)} seconds. Safari can't play some MKV files or codecs.`
      );
    }, deadline);
  }

  // --- MKV repackager (see remux.js) -------------------------------------------------
  // MKVs are rewrapped as MP4 inside the app when the host allows it; then
  // Safari plays them like any other video. Otherwise the link goes to Safari
  // as it is, with the checks above.
  let remux = null;
  let viaRelayUsed = false;
  let remuxTriedFor = "";
  let remuxNote = ""; // why the repackager couldn't be used, for Playback Info
  let loadSeq = 0; // bumps on every loadSource; an older load stops at its next check
  // Where the current load was asked to start. A source that fails before
  // it plays has currentTime 0, so a switch or retry would otherwise lose
  // your place and start the episode from the beginning.
  let intendedStart = 0;
  function resumePoint() {
    return started() && video.currentTime > 0 ? video.currentTime : intendedStart;
  }
  // HLS in a browser that can't play it itself (the TV's): hls.js feeds the
  // video through Media Source. Never used on the iPad, which plays HLS.
  let hls = null;
  let hlsNote = ""; // why hls.js stopped, for Playback Info and reports
  let hlsRecovered = false;
  const tried = []; // sources that didn't play this time, and why

  // Error messages from the video library and Safari can quote the whole
  // link (e.g. "Error fetching https://host/<debrid key>/file.mkv"). Reports
  // keep only the server name of any link they mention.
  const LINK_RE = /\b[a-z][a-z0-9+.-]*:\/\/([^\s/?#"'<>]+)[^\s"'<>]*/gi;
  const scrubLinks = (value) => {
    if (typeof value === "string") return value.replace(LINK_RE, (_, host) => `<${host}>`);
    if (Array.isArray(value)) return value.map(scrubLinks);
    return value;
  };

  // Sends a short playback-problem report to the stream relay (kept 7 days
  // on that relay's Cloudflare account) so failures can be looked into. Only
  // the add-on, server name, file title and error go: never the link
  // itself, which can hold a debrid key.
  function report(stage, extra = {}) {
    // Off unless turned on in Settings: reports go to the relay's owner.
    if (offline || !pref("pb.streamRelay", true) || !pref("pb.reports", false)) return;
    const base = String(pref("pb.streamRelayUrl", "") || DEFAULT_STREAM_RELAY).replace(/\/+$/, "");
    if (!/^https:\/\/[^\s/?#]+$/.test(base)) return;
    let host = "";
    try {
      host = new URL(playback.url).host;
    } catch (_) {
      host = "";
    }
    const body = JSON.stringify({
      stage,
      addon: playback.addonName || "",
      title: scrubLinks(String(playback.streamTitle || "")).slice(0, 140),
      host,
      ua: navigator.userAgent.slice(0, 200),
      mms: !!window.ManagedMediaSource,
      mse: !!window.MediaSource,
      standalone: window.navigator.standalone === true,
      t: Math.round(video.currentTime || 0),
      ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, scrubLinks(v)]))
    });
    fetch(`${base}/log`, {
      method: "POST",
      body,
      headers: { "Content-Type": "text/plain" },
      keepalive: true
    }).catch(() => {});
  }
  const errorText = (error) =>
    [error?.message, error?.detail].filter(Boolean).join(" · ").slice(0, 160) || String(error);
  // MKV by its link, its title, the add-on's file name / description or the
  // file name sent with Play on TV (mkvByName).
  const looksMkv = (url) =>
    mkvByName(url, playback) || (!!playback.stream && playability(playback.stream) === "external");
  function stopRemux() {
    remux?.destroy();
    remux = null;
    video.disableRemotePlayback = false;
  }
  function stopHls() {
    hls?.destroy();
    hls = null;
  }
  // A decoding hiccup: hls.js can often carry on after one reset.
  function recoverHls() {
    if (!hls || hlsRecovered) return false;
    hlsRecovered = true;
    hls.recoverMediaError();
    return true;
  }
  const HLS_VIDEO_FAILED = "This stream's video can't play on this device.";
  async function playHls(url, startAt, seq) {
    const current = () => !closed && seq === loadSeq && url === playback.url;
    let Hls = null;
    try {
      Hls = (await import("../../vendor/hls.min.mjs")).default;
    } catch (error) {
      if (!current()) return;
      hlsNote = `Couldn't load hls.js: ${errorText(error)}`;
      cantPlay("This stream couldn't start.");
      return;
    }
    if (!current()) return;
    if (!Hls.isSupported()) {
      // No Media Source after all: let the browser try the link itself.
      if (freshPlayerFor(url, startAt)) return;
      video.src = url;
      video.play().catch(() => {});
      return;
    }
    stopHls();
    const instance = new Hls({
      enableWorker: true,
      // A stream with several qualities: hls.js starts from a 0.5 Mbps guess
      // and climbs, so the first minute looks soft. The TV is on home Wi-Fi
      // or a cable: start from 20 Mbps and drop only if it can't keep up.
      // The TV browser has little memory for video: keep only the last 30
      // seconds behind the playhead, so a long 4K episode doesn't fill it
      // and stall halfway through.
      ...(isTvMode() ? { abrEwmaDefaultEstimate: 20e6, backBufferLength: 30 } : {}),
      // The ES module build only uses a worker when given its file.
      workerPath: new URL("../../vendor/hls.worker.js", import.meta.url).href,
      startPosition: startAt > 0 ? startAt : -1
    });
    hls = instance;
    hlsRecovered = false;
    instance.on(Hls.Events.ERROR, (_, data) => {
      if (!data?.fatal || hls !== instance) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && recoverHls()) return;
      hlsNote = `${data.type}: ${data.details}`;
      report("hlsjs-error", { note: hlsNote });
      if (current())
        cantPlay(
          data.type === Hls.ErrorTypes.NETWORK_ERROR
            ? "The stream's server stopped answering."
            : HLS_VIDEO_FAILED
        );
    });
    instance.on(Hls.Events.MANIFEST_PARSED, () => {
      if (hls === instance) video.play().catch(() => {});
    });
    instance.loadSource(url);
    instance.attachMedia(video);
  }
  function preferredRemuxAudio(handle) {
    for (const lang of [pref("pb.audioLang", ""), pref("pb.audioLang2", "")].filter(Boolean)) {
      const match = handle.audio.find(
        (a) => a.playable && a.language && languageName(a.language) === languageName(lang)
      );
      if (match) return match.id;
    }
    return null;
  }
  // A download saved on this device. MKVs are repackaged from the file, the
  // same way as when streaming; other files play straight from it.
  let offlineUrl = "";
  async function loadOffline(startAt, { forceRemux = false } = {}) {
    const seq = ++loadSeq;
    const stale = () => closed || seq !== loadSeq;
    stopRemux();
    stopHls();
    if (offlineUrl) URL.revokeObjectURL(offlineUrl);
    offlineUrl = "";
    remuxNote = "";
    watchStart({ reason: "This download didn't start playing." });
    setLoading("Opening your download…");
    let file = null;
    try {
      file = await downloadedFile(playback.offlineId);
    } catch (_) {
      file = null;
    }
    if (stale()) return;
    if (!file?.size) {
      failing = true;
      clearWatch();
      showError(
        "This download isn't on this iPad any more. iPadOS may have cleared it to make room."
      );
      return;
    }
    const entry = getDownload(playback.offlineId);
    const isMkv = entry?.container ? entry.container === "mkv" : looksMkv(playback.url);
    if ((forceRemux || isMkv) && remuxAvailable()) {
      remuxTriedFor = playback.url;
      clearTimeout(giveUpTimer);
      clearTimeout(stallTimer);
      setLoading("Preparing the video…");
      try {
        const handle = await openMkv(file);
        if (stale()) {
          handle.input.dispose?.();
          return;
        }
        stopRemux();
        remux = playMkv(handle, video, {
          startAt,
          audioId: preferredRemuxAudio(handle),
          onError: (error) => {
            remuxNote = `Stopped: ${errorText(error)}`;
            if (seq === loadSeq) cantPlay("Repackaging this video stopped working.");
          }
        });
        video.play().catch(() => {});
        watchStart({ deadline: 45000, reason: "This download didn't start playing." });
        renderToolbar();
        return;
      } catch (error) {
        if (stale()) return;
        remuxNote = errorText(error);
        if (error?.kind === "unsupported" || forceRemux) {
          cantPlay(error?.message || "This download can't play on this iPad.");
          return;
        }
      }
      watchStart({ reason: "This download didn't start playing." });
    }
    offlineUrl = URL.createObjectURL(file);
    video.src = offlineUrl;
    video.play().catch(() => {});
  }

  async function loadSource(url, startAt = 0, { forceRemux = false } = {}) {
    intendedStart = startAt;
    // Another file can have other timing: hear it afresh.
    if (url !== heardUrl) clearSpeechLog();
    heardUrl = url;
    if (offline) return loadOffline(startAt, { forceRemux });
    // "Try again" or the repackager retry can start a load while another is
    // still opening the same link: only the newest one may go on.
    const seq = ++loadSeq;
    const stale = () => closed || seq !== loadSeq || url !== playback.url;
    stopRemux();
    stopHls();
    viaRelayUsed = false;
    remuxNote = "";
    hlsNote = "";
    watchStart();
    const method = playMethod({
      url,
      mkv: (forceRemux || looksMkv(url)) && pref("pb.remux", true) && remuxAvailable(),
      canNativeHls: !!video.canPlayType("application/vnd.apple.mpegurl"),
      hasMse: !!(window.MediaSource || window.ManagedMediaSource),
      // The TV uses hls.js: its own "maybe" for HLS can't be relied on.
      tv: isTvMode()
    });
    if (method === "hlsjs") {
      await playHls(url, startAt, seq);
      return;
    }
    if (method === "remux") {
      remuxTriedFor = url;
      // Preparing the MKV keeps its own time limit (openMkv), so the
      // watchdog must not declare failure mid-preparation; the 9 s
      // "ways out" hint stays on, since waiting feels the same either way.
      clearTimeout(giveUpTimer);
      clearTimeout(stallTimer);
      setLoading(forceRemux ? "Trying it as an MKV…" : "Preparing MKV…");
      try {
        let handle;
        try {
          handle = await openMkv(url);
        } catch (error) {
          remuxNote = `Direct: ${errorText(error)}`;
          // The host won't let the app read the file: go through the relay.
          const viaRelay =
            error?.kind === "blocked" && pref("pb.streamRelay", true)
              ? relayed(url, pref("pb.streamRelayUrl", "") || DEFAULT_STREAM_RELAY)
              : "";
          if (!viaRelay || stale()) throw error;
          try {
            handle = await openMkv(viaRelay);
          } catch (relayError) {
            remuxNote += ` | Relay: ${errorText(relayError)}`;
            throw relayError;
          }
          viaRelayUsed = true;
        }
        remuxNote = "";
        if (stale()) {
          handle.input.dispose?.();
          return;
        }
        if (!playback.offlineId) noteBuiltInSubtitles(handle.url, seq);
        report("repackaged", {
          viaRelay: viaRelayUsed,
          video: handle.videoCodec,
          audio: handle.audio.map((a) => `${a.codecString || a.codec}${a.playable ? "" : " (no)"}`),
          duration: Math.round(handle.duration)
        });
        stopRemux();
        remux = playMkv(handle, video, {
          startAt,
          audioId: preferredRemuxAudio(handle),
          onError: (error) => {
            remuxNote = `Stopped: ${errorText(error)}`;
            report("repackager-stopped", { note: remuxNote });
            if (seq === loadSeq && url === playback.url)
              cantPlay("Repackaging this MKV stopped working.");
          }
        });
        video.play().catch(() => {});
        // The repackager is reading a big file: give the first picture more
        // time than a direct stream before giving up, and say what's slow.
        watchStart({
          deadline: 45000,
          reason: "Loading this stream is very slow. The source's connection may be the problem."
        });
        renderToolbar();
        return;
      } catch (error) {
        if (stale()) return;
        report("repackager-failed", {
          kind: error?.kind || "",
          note: remuxNote || errorText(error),
          forced: forceRemux
        });
        // A file with formats Safari can't play, or a host that never
        // answered: handing the same link to Safari won't go better.
        if (error?.kind === "unsupported" || error?.kind === "timeout") {
          cantPlay(error.message);
          return;
        }
        // Already handed to Safari once and it failed: move on.
        if (forceRemux) {
          cantPlay("Safari can't play this file.");
          return;
        }
        // The host doesn't allow it (CORS): let Safari try the link itself.
      }
      watchStart(); // the direct attempt below gets the normal watchdog
    }
    if (freshPlayerFor(url, startAt)) return;
    video.src = url;
    preflight(url);
    video.play().catch(() => {});
  }

  // Once the sound goes through the app's volume control (a volume swipe on
  // the iPad), a link from another site would play silent in this player.
  // Open the link in a fresh player instead, at the same point.
  function freshPlayerFor(url, startAt) {
    if (!volume.routed() || canRouteAudio(url, location.origin)) return false;
    const at = startAt > 0 ? startAt : video.currentTime || 0;
    save(true);
    startPlayback({ ...playback, url, startAt: at }, { replace: true });
    return true;
  }
  // The same video in a fresh player (a new video element), at this point.
  function reopenAt(at) {
    save(true);
    startPlayback({ ...playback, startAt: at }, { replace: true });
  }

  // MKVs: read the file's header while it loads. If it holds formats Safari
  // can't play (e.g. DTS or TrueHD audio), don't wait for the timeout.
  async function preflight(url) {
    if (!/\bmkv\b/i.test(`${url} ${playback.streamTitle || ""}`)) return;
    const result = await probeStream(url).catch(() => null);
    if (closed || url !== playback.url || started() || !result?.mkv?.tracks?.length) return;
    const tracks = result.mkv.tracks;
    const videoTracks = tracks.filter((t) => t.type === "video");
    const audio = tracks.filter((t) => t.type === "audio");
    const bad = [
      ...videoTracks.filter((t) => describeCodec(t.codec).ok === false),
      ...(audio.length && audio.every((t) => describeCodec(t.codec).ok === false) ? audio : [])
    ];
    if (bad.length)
      cantPlay(
        `This file uses ${[...new Set(bad.map((t) => describeCodec(t.codec).label))].join(" and ")}, which Safari can't play.`
      );
  }

  async function cantPlay(reason) {
    if (failing || closed) return;
    const note = remuxNote || hlsNote;
    const entry = `${playback.addonName || "Source"}: ${reason}${note ? ` (${note})` : ""}`.slice(
      0,
      220
    );
    if (tried[tried.length - 1] !== entry) tried.push(entry);
    report("cant-play", {
      reason,
      note,
      remux: !!remux,
      hlsjs: !!hls,
      readyState: video.readyState,
      networkState: video.networkState,
      mediaError: video.error ? `${video.error.code} ${video.error.message || ""}`.trim() : ""
    });
    // Safari couldn't open it and it wasn't tried as an MKV (its name didn't
    // say): give the repackager one go before moving on.
    if (
      !remux &&
      remuxTriedFor !== playback.url &&
      pref("pb.remux", true) &&
      remuxAvailable() &&
      !/m3u8|\/hls\//i.test(playback.url)
    ) {
      clearWatch();
      hideStuck();
      loadSource(playback.url, Math.max(0, resumePoint() || 0), { forceRemux: true });
      return;
    }
    failing = true;
    clearWatch();
    hideStuck();
    if (!offline && (await tryNextSource())) return;
    showError(reason);
  }

  function showError(reason) {
    spinner.classList.remove("is-on");
    // A skip button, or the Next Episode card's Play, left with the focus
    // would keep OK from the error's buttons.
    if (shownSegment) hideSkip();
    const playNext = nextCard.querySelector(".player-next-play");
    if (document.activeElement === segmentButton || document.activeElement === playNext) {
      document.activeElement.blur();
    }
    errorBox.classList.remove("is-hidden");
    if (offline) {
      fill(
        errorBox,
        h("div.player-error-title", {}, "This download won't play"),
        h(
          "div.player-error-text",
          {},
          `${reason || "Safari can't play this file."} Nuvio can delete it and download a version that plays (the smallest 1080p one) as soon as you're online.`
        ),
        h(
          "div.player-error-actions",
          {},
          getDownload(playback.offlineId)
            ? h(
                "button.pill-button",
                {
                  type: "button",
                  onclick: () => {
                    if (replaceDownload(playback.offlineId))
                      toast(
                        navigator.onLine === false
                          ? "It will download again when you're online."
                          : "Downloading a version that plays. It's in Downloads."
                      );
                    back();
                  }
                },
                "Download a version that plays"
              )
            : null,
          h("button.pill-button.is-ghost", { type: "button", onclick: () => back() }, "Close")
        )
      );
      showControls(true);
      return;
    }
    fill(
      errorBox,
      h("div.player-error-title", {}, "This stream won't play here"),
      h(
        "div.player-error-text",
        {},
        `${reason || "This is usually an MKV file or an unsupported codec."} Open it in VLC, or pick another source.`
      ),
      h(
        "div.player-error-actions",
        {},
        externalPlayerLinks(playback.url).map((link) =>
          h("a.pill-button", { href: link.href }, link.label)
        ),
        h(
          "button.pill-button.is-ghost",
          { type: "button", onclick: () => copyLink(playback.url) },
          "Copy link"
        ),
        h("button.pill-button.is-ghost", { type: "button", onclick: openSources }, "Other sources")
      )
    );
    showControls(true);
  }

  video.addEventListener("error", () => {
    if (!video.getAttribute("src")) return;
    if (!errorBox.classList.contains("is-hidden")) return;
    // hls.js doesn't watch the video's own errors: give it the same one reset.
    if (hls) {
      if (!recoverHls()) cantPlay(HLS_VIDEO_FAILED);
      return;
    }
    cantPlay("Safari can't play this file.");
  });
  video.addEventListener("loadedmetadata", () => {
    clearTimeout(hintTimer);
    clearTimeout(giveUpTimer);
    hideStuck();
    showStatusNote();
  });
  function showStatusNote() {
    statusBox.classList.add("is-hidden");
    if (!isStatusClip()) return;
    const url = playback.url;
    fill(
      statusBox,
      h(
        "div.player-stuck-text",
        {},
        "This source sent a short message video, not the episode (for example \u201cstill downloading\u201d or \u201csyncing your library\u201d). It isn't saved as watched. Try again in a minute, or pick another source."
      ),
      h(
        "div.player-stuck-actions",
        {},
        h(
          "button.pill-button",
          {
            type: "button",
            onclick: () => {
              statusBox.classList.add("is-hidden");
              if (url === playback.url) loadSource(url, resumePoint());
            }
          },
          "Try again"
        ),
        h(
          "button.pill-button.is-ghost",
          {
            type: "button",
            onclick: () => {
              statusBox.classList.add("is-hidden");
              openSources();
            }
          },
          "Other sources"
        )
      )
    );
    statusBox.classList.remove("is-hidden");
  }
  // Playing, then stuck buffering for a long time: offer the same ways out.
  video.addEventListener("waiting", () => {
    clearTimeout(stallTimer);
    if (!started()) return;
    const at = video.currentTime;
    stallTimer = setTimeout(() => {
      if (closed || video.paused || Math.abs(video.currentTime - at) > 0.5) return;
      stuckActions("Still buffering. The connection to this source is slow.");
    }, STALL_HINT_MS);
  });
  for (const event of ["playing", "seeked", "pause"])
    video.addEventListener(event, () => {
      clearTimeout(stallTimer);
      if (started()) hideStuck();
    });

  // Keyboard (iPad keyboards and Bluetooth remotes).
  const onKey = (event) => {
    if (event.target instanceof HTMLInputElement) return;
    // On a TV the remote's keys arrive as "nuvio:tvkey" (below). Stop OK
    // from also pressing the focused button a second time.
    if (isTvMode()) {
      if (keyAction(event) === "ok") event.preventDefault();
      // A key press lets the sound boost start if the browser held it back.
      volume.prepare();
      return;
    }
    if (event.key === " ") {
      event.preventDefault();
      togglePlay();
    } else if (event.key === "ArrowLeft") seekBy(-10);
    else if (event.key === "ArrowRight") seekBy(10);
    else if (event.key === "Escape" && panelHost.firstChild) closePanel();
  };
  document.addEventListener("keydown", onKey);

  // TV remote (tv.js sends these only in TV mode, on the player). With no
  // button focused, the remote drives the video; Up moves onto the controls
  // and the arrows then move between them.
  const reachable = (el) =>
    !el.disabled && el.getClientRects().length > 0 && getComputedStyle(el).pointerEvents !== "none";
  const tvButtons = (scope) =>
    Array.from(scope.querySelectorAll("button, a[href], .player-progress[tabindex]")).filter(
      (el) => reachable(el) && (scope !== root || !panelHost.contains(el))
    );
  function tvScope() {
    return panelHost.firstChild || root;
  }
  // The focused button the remote acts on, or null. One left focused on
  // controls that have since faded out doesn't count.
  function tvFocused() {
    const el = document.activeElement;
    if (!el || el === document.body || !tvScope().contains(el)) return null;
    if (!reachable(el)) {
      el.blur();
      return null;
    }
    return el;
  }
  function tvFocus(el) {
    if (!el) return false;
    el.focus();
    return true;
  }
  // Where Up (or any arrow, in a panel or on an error) lands first.
  function tvEntry() {
    if (panelHost.firstChild) {
      const list = tvButtons(panelHost);
      return (
        list.find((el) => el.classList.contains("is-selected")) ||
        list.find((el) => !el.classList.contains("player-panel-close")) ||
        list[0]
      );
    }
    for (const box of [errorBox, stuckBox, statusBox]) {
      if (!box.classList.contains("is-hidden")) {
        // A button of the app before a link to another player.
        const list = tvButtons(box);
        const first = list.find((el) => el.tagName === "BUTTON") || list[0];
        if (first) return first;
      }
    }
    return tvButtons(toolbar)[0];
  }
  function tvMove(from, dir) {
    const buttons = tvButtons(tvScope()).filter((el) => el !== from);
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    const id = pickNext(
      rect(from),
      buttons.map((el, i) => ({ id: i, rect: rect(el) })),
      dir
    );
    return id == null ? null : buttons[id];
  }
  const onTvKey = (event) => {
    const action = event.detail?.action;
    if (!action || closed) return;
    if (action === "stop") {
      back();
      return;
    }
    if (action === "back") {
      if (remoteScrub) cancelScrub();
      else if (panelHost.firstChild) closePanel();
      // Back puts the Next Episode card away and keeps watching to the end.
      else if (nextCard.classList.contains("is-on")) hideNextCard();
      else back();
      return;
    }
    if (locked) {
      setLocked(false);
      return;
    }
    if (action === "play") {
      video.play().catch(() => {});
      wake();
      return;
    }
    if (action === "pause") {
      video.pause();
      wake();
      return;
    }
    if (action === "playpause") {
      togglePlay();
      return;
    }
    if (action === "rw" || action === "ff") {
      scrubBy(action === "rw" ? -1 : 1, !!event.detail?.held);
      return;
    }
    // OK while moving along the bar: go there now.
    if (action === "ok" && remoteScrub) {
      commitScrub();
      return;
    }
    // Controls that had faded out: a button left focused on them doesn't
    // count, so OK and the arrows drive the video again. Read this before
    // wake() shows the controls (and makes that button reachable again).
    if (!root.classList.contains("controls-visible") && chrome.contains(document.activeElement))
      document.activeElement.blur();
    const focused = tvFocused();
    const errorShown = !errorBox.classList.contains("is-hidden");
    // Down with nothing focused means "keep watching": leave the controls hidden.
    if (action === "down" && !focused && !panelHost.firstChild && !errorShown) return;
    wake();
    if (action === "ok") {
      if (!focused) {
        if (panelHost.firstChild || errorShown) tvFocus(tvEntry());
        else togglePlay();
        return;
      }
      if (focused === progress) {
        togglePlay();
        return;
      }
      focused.click();
      // A button that opened a panel: carry on inside it.
      if (panelHost.firstChild && !panelHost.contains(document.activeElement))
        requestAnimationFrame(() => tvFocus(tvEntry()));
      return;
    }
    if (!["up", "down", "left", "right"].includes(action)) return;
    const plan = playerArrow({
      action,
      focused: !!focused,
      // Left and Right still seek on Skip Intro and the Next Episode card.
      onSkip: focused === segmentButton || nextCard.contains(focused),
      onBar: focused === progress,
      panelOpen: !!panelHost.firstChild,
      errorShown
    });
    if (plan === "move") {
      const next = tvMove(focused, action);
      if (next) next.focus();
      // Down past the last row: back to watching; the controls fade as usual.
      else if (action === "down" && !panelHost.firstChild) focused.blur();
    } else if (plan === "enter") tvFocus(tvEntry());
    else if (plan === "back" || plan === "forward")
      scrubBy(plan === "back" ? -1 : 1, !!event.detail?.held);
  };
  window.addEventListener("nuvio:tvkey", onTvKey);

  // Lock screen / Control Center controls (title, artwork, play/pause, skip,
  // scrubbing and Next Episode), kept in sync with the video.
  const session = "mediaSession" in navigator ? navigator.mediaSession : null;
  const sessionActions = [
    "play",
    "pause",
    "seekbackward",
    "seekforward",
    "seekto",
    "previoustrack",
    "nexttrack",
    "stop"
  ];
  function setAction(name, handler) {
    try {
      session?.setActionHandler(name, handler);
    } catch (_) {
      /* not supported by this browser */
    }
  }
  let closed = false;
  let ourMetadata = null;
  function updateSession() {
    if (!session || closed) return;
    const art = [];
    const background = meta?.background || playback.background;
    if (background && /^https?:/.test(background))
      art.push({ src: background, sizes: "1280x720", type: "image/jpeg" });
    if (playback.poster && /^https?:/.test(playback.poster))
      art.push({ src: playback.poster, sizes: "300x450", type: "image/jpeg" });
    try {
      session.metadata = ourMetadata = new MediaMetadata({
        title: isEpisode
          ? playback.episodeTitle || `Episode ${playback.episode}`
          : playback.name || "",
        artist: isEpisode
          ? `${playback.name} · S${playback.season} E${playback.episode}`
          : String(playback.year || ""),
        album: "Nuvio",
        artwork: art
      });
    } catch (_) {
      /* ignore */
    }
    setAction("play", () => video.play().catch(() => {}));
    setAction("pause", () => video.pause());
    setAction("stop", () => back());
    setAction("seekbackward", (d) => seekBy(-(d?.seekOffset || 10)));
    setAction("seekforward", (d) => seekBy(d?.seekOffset || 10));
    setAction("seekto", (d) => {
      if (!Number.isFinite(video.duration) || d?.seekTime == null) return;
      if (d.fastSeek && "fastSeek" in video) video.fastSeek(d.seekTime);
      else video.currentTime = d.seekTime;
      syncPosition();
    });
    setAction("previoustrack", null);
    setAction("nexttrack", nextVideo ? () => playNext() : null);
  }
  function syncPosition() {
    if (!session?.setPositionState || closed) return;
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    try {
      session.setPositionState({
        duration,
        playbackRate: video.playbackRate || 1,
        position: Math.min(duration, Math.max(0, video.currentTime || 0))
      });
    } catch (_) {
      /* ignore */
    }
  }
  if (session) {
    updateSession();
    for (const event of ["loadedmetadata", "ratechange", "seeked", "play"])
      video.addEventListener(event, syncPosition);
    video.addEventListener("play", () => !closed && (session.playbackState = "playing"));
    video.addEventListener("pause", () => !closed && (session.playbackState = "paused"));
  }

  applySubtitleStyle();
  const onPrefChange = (event) => {
    if (String(event.detail?.key || "").startsWith("subs.") || event.detail?.key === "*") {
      stripSdhOn = pref("subs.stripSdh", false);
      applySubtitleStyle();
    }
  };
  window.addEventListener("nuvio:pref", onPrefChange);
  renderToolbar();
  syncPlayState();
  setLoading("Connecting to the stream…");
  spinner.classList.add("is-on");
  writeJSON(LAST_PLAYER_KEY, {
    ...playback,
    stream: undefined,
    startAt: undefined,
    profileId: store.activeProfileId,
    at: Date.now()
  });
  loadSource(playback.url, resumeAt);
  video.play().catch(() => {
    /* autoplay may need a tap; the play button is shown */
  });
  wake();
  loadSubtitles();
  loadMeta();

  return {
    el: root,
    destroy() {
      watchTracker.pause();
      save(true);
      settleProgress();
      clearTimeout(hideTimer);
      clearTimeout(pauseTimer);
      clearTimeout(levelHideTimer);
      clearInterval(nextTimer);
      clearInterval(nativeWatch);
      stopSyncListening();
      cancelAnimationFrame(subFrame);
      window.removeEventListener("nuvio:pref", onPrefChange);
      window.removeEventListener("offline", onOffline);
      try {
        localStorage.removeItem(LAST_PLAYER_KEY);
      } catch (_) {
        /* ignore */
      }
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("nuvio:tvkey", onTvKey);
      closed = true;
      if (remoteScrub) clearTimeout(remoteScrub.timer);
      clearTimeout(endStall);
      clearInterval(handoffTimer);
      handoff.stop();
      clearWatch();
      stopRemux();
      stopHls();
      if (offlineUrl) URL.revokeObjectURL(offlineUrl);
      // Clear the lock screen, unless the next episode's player already took it.
      if (session && (!session.metadata || session.metadata === ourMetadata)) {
        for (const name of sessionActions) setAction(name, null);
        try {
          session.metadata = null;
          session.playbackState = "none";
        } catch (_) {
          /* ignore */
        }
      }
      video.pause();
      video.removeAttribute("src");
      video.load();
      volume.destroy();
      suspendAudio();
    }
  };
}
