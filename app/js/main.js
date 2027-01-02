// First: picks up a "Share your setup" link (#setup=…) and takes it out of
// the address before the router reads it.
import { offerPendingSetup } from "./setupShare.js";
import "./sentry.js";
import "./prefs.js";
import { h, prefersReducedMotion, fill } from "./dom.js";
import { store } from "./store.js";
import { navigate, onRoute, parseRoute } from "./router.js";
import { createTabBar, setActiveTab, refreshTabAvatar, setTabBadge } from "./tabbar.js";
import { renderHome } from "./screens/home.js";
import { renderDiscover } from "./screens/discover.js";
import { renderLibrary } from "./screens/library.js";
import { renderDownloads } from "./screens/downloads.js";
import { downloadsSummary, mountDownloadChip } from "./downloads.js";
import { renderSettings } from "./settings/screen.js";
import { renderStreams } from "./screens/streams.js";
import { renderDetail } from "./screens/detail.js";
import { renderCollectionFolder } from "./screens/collections.js";
import { renderPerson, renderCompany } from "./screens/entity.js";
import { renderPlayer } from "./screens/player.js";
import { renderProfiles, showSplash } from "./screens/profiles.js";
import { closeAllSheets, openSheet } from "./sheet.js";
import { pref } from "./prefs.js";
import { startPlayback } from "./screens/streams.js";
import { checkReleaseAlerts } from "./services/alerts.js";
import { account, downloadAccount } from "./services/nuvioAccount.js";
import { setupAppMode } from "./install.js";
import { syncPushShows } from "./services/push.js";
import { runAutoLibrary } from "./smart.js";
import { renderStats } from "./screens/stats.js";
import { renderCalendar } from "./screens/calendar.js";
import { renderLive } from "./screens/live.js";
import { refreshEpisodeNews, newEpisodeList } from "./episodeNews.js";
import { pullCompanion } from "./services/companionSync.js";
import { startCastReceiver } from "./services/cast.js";
import { startHandoffWatch } from "./services/handoff.js";
import { watchViewport } from "./viewport.js";
import { initTvMode, isTvMode } from "./tv.js";

initTvMode();
watchViewport();

const TAB_ROUTES = new Set([
  "home",
  "search",
  "library",
  "live",
  "calendar",
  "downloads",
  "profile"
]);
const view = h("main.view");
document.body.append(view);
createTabBar();

let current = null; // { key, screen }
let homeScreen = null;
const scrollByKey = new Map();

function routeKey(route) {
  return [route.name, ...route.params].join("/");
}

function setActiveProfile(profile) {
  store.activeProfileId = profile.id;
  store.rememberProfile(profile.id);
  try {
    sessionStorage.setItem("nuvioTouch.activeProfile", profile.id);
  } catch (_) {
    /* ignore */
  }
  homeScreen?.destroy?.();
  homeScreen = null;
  refreshTabAvatar();
}

function build(route) {
  switch (route.name) {
    case "home":
      if (!homeScreen) homeScreen = renderHome();
      return homeScreen;
    case "search":
      return renderDiscover(route.params);
    case "library":
      return renderLibrary();
    case "calendar":
      return renderCalendar();
    case "live":
      return renderLive(route.params);
    case "downloads":
      return renderDownloads(route.params);
    case "stats":
      return renderStats();
    case "profile":
      return renderSettings(route.params);
    case "addons":
      return renderSettings(["addons"]);
    case "streams":
      return renderStreams();
    case "detail":
      return renderDetail(route.params);
    case "collection":
      return renderCollectionFolder(route.params);
    case "person":
      return renderPerson(route.params);
    case "company":
      return renderCompany(route.params);
    case "play":
      return renderPlayer();
    case "profiles":
      return renderProfiles({
        onChosen: (profile) => {
          setActiveProfile(profile);
          navigate("home", { replace: true });
          runLaunchTasks();
          // Launch tasks run once, so a TV signed in on this picker (or in
          // Settings) after launch starts Play on TV here. Does nothing if
          // it's already running.
          startCastReceiver();
          startHandoffWatch();
        }
      });
    default:
      return null;
  }
}

function show(route, direction) {
  closeAllSheets();
  if (!store.activeProfileId && route.name !== "profiles") {
    navigate("profiles", { replace: true });
    return;
  }
  const screen = build(route);
  if (!screen) {
    navigate("home", { replace: true });
    return;
  }
  // A friend's setup link waiting: offer it on Home once the screen is up
  // (sheets close on every route change, so not before).
  if (route.name === "home") {
    setTimeout(() => parseRoute().name === "home" && offerPendingSetup(), 700);
  }
  const key = routeKey(route);
  if (current) {
    scrollByKey.set(current.key, window.scrollY);
    if (current.screen !== homeScreen) current.screen.destroy?.();
  }

  const swap = () => {
    fill(view, screen.el);
    document.body.dataset.route = route.name;
    setActiveTab(route.name, TAB_ROUTES.has(route.name));
    updateNewsBadge();
    screen.onShow?.();
    const y = direction === "back" ? scrollByKey.get(key) || 0 : 0;
    window.scrollTo(0, y);
  };
  current = { key, screen };

  // A new screen while the last animation is still running: finish that one
  // at once instead of letting the browser cancel it mid-way (which flickers).
  activeTransition?.skipTransition?.();
  activeTransition = null;
  // Not on the TV: a full-screen transition costs a weak TV more than it shows.
  const animate =
    document.startViewTransition && !prefersReducedMotion() && !isTvMode() && route.name !== "play";
  if (!animate) return swap();
  const kind =
    route.name === "detail" || route.name === "streams" || direction === "back"
      ? direction
      : "fade";
  document.documentElement.dataset.transition =
    TAB_ROUTES.has(route.name) && direction !== "back" ? "fade" : kind;
  const transition = document.startViewTransition(swap);
  activeTransition = transition;
  transition.ready.catch(() => {});
  transition.updateCallbackDone.catch(() => {});
  transition.finished
    .catch(() => {})
    .finally(() => {
      if (activeTransition === transition) activeTransition = null;
      delete document.documentElement.dataset.transition;
    });
}
let activeTransition = null;

onRoute(show);

// Rebuild Home when its layout settings change.
window.addEventListener("nuvio:pref", (event) => {
  const key = String(event.detail?.key || "");
  if (key === "*" || /^(home|cw|poster|depth|tmdb|mdb|collections)\./.test(key)) {
    homeScreen?.destroy?.();
    homeScreen = null;
  }
});

// Rebuild Home's rows when add-ons or collections change.
window.addEventListener("nuvio:collections-changed", () => {
  homeScreen?.destroy?.();
  homeScreen = null;
});
window.addEventListener("nuvio:addons-changed", () => {
  homeScreen?.destroy?.();
  homeScreen = null;
});

// "Resume prompt on launch": offer to continue when the app was closed
// while a video was playing.
function offerResume() {
  if (!pref("cw.resumePrompt", false)) return;
  let last = null;
  try {
    last = JSON.parse(localStorage.getItem("nuvioTouch.lastPlayer") || "null");
    localStorage.removeItem("nuvioTouch.lastPlayer");
  } catch (_) {
    return;
  }
  if (!last?.url || last.profileId !== store.activeProfileId) return;
  const progress = store.progressMap()[last.videoId];
  if (!progress) return;
  const label = last.season ? `${last.name} · S${last.season} E${last.episode}` : last.name;
  const sheet = openSheet({
    title: "Continue watching?",
    content: h(
      "div.form",
      {},
      h("p.form-hint", {}, label),
      h(
        "div.form-actions",
        {},
        h("button.pill-button", { type: "button", onclick: () => sheet.close() }, "Not now"),
        h(
          "button.play-button",
          {
            type: "button",
            onclick: () => {
              sheet.close();
              startPlayback({ ...last, profileId: undefined, at: undefined });
            }
          },
          "Resume"
        )
      )
    )
  });
}

async function boot() {
  let firstLaunch = true;
  try {
    // This tab's profile, or (with Remember Last Profile on) the last one used.
    let remembered = sessionStorage.getItem("nuvioTouch.activeProfile");
    if (!remembered && pref("adv.rememberProfile", true)) remembered = store.lastProfileId();
    const profile = store.profiles().find((p) => p.id === remembered);
    if (profile) {
      firstLaunch = !sessionStorage.getItem("nuvioTouch.activeProfile");
      setActiveProfile(profile);
    }
  } catch (_) {
    /* ignore */
  }
  if (firstLaunch) await showSplash();
  show(parseRoute(), "forward");
  if (store.activeProfileId) runLaunchTasks();
}

// Pull the latest from the Nuvio account (what was watched or saved on the
// other devices), then rebuild Home.
// Nothing changed for this profile (the TV syncs every minute): Home stays as
// it is, so its focus and hero don't reset.
function refreshFromAccount() {
  if (!account()) return;
  const before = store.profileFingerprint();
  downloadAccount()
    // Stats, hidden Continue Watching cards and seen episodes from the other
    // devices (what the Nuvio account doesn't keep).
    .then(() => pullCompanion().catch(() => {}))
    .then(() => runAutoLibrary().catch(() => {}))
    .then(() => {
      if (before !== null && store.profileFingerprint() === before) return;
      // Rebuild Home now only if it won't jump while someone is scrolling it
      // (or, on the TV, moving around it with the remote).
      const rebuildNow = parseRoute().name === "home" && window.scrollY < 80 && !remoteBusy();
      // The TV keeps the remote's place on the card nearest the one focused.
      if (rebuildNow) window.dispatchEvent(new CustomEvent("nuvio:home-rebuild"));
      homeScreen?.destroy?.();
      homeScreen = null;
      if (rebuildNow) show(parseRoute(), "forward");
    })
    .catch(() => {});
}

// The TV app stays open for hours without being hidden, so it also syncs
// on its own: when you come back to Home, and every minute while the remote
// is left alone, if the last sync is over a minute old. Whatever the iPad
// watched or saved then shows up on the TV within about a minute.
const TV_SYNC_MS = 60 * 1000;
let lastRemoteKey = 0;
window.addEventListener("keydown", () => (lastRemoteKey = Date.now()), {
  capture: true,
  passive: true
});
function remoteBusy() {
  return isTvMode() && Date.now() - lastRemoteKey < 5000;
}
function tvSyncIfStale() {
  if (!isTvMode() || !launchTasksDone || !store.activeProfileId || !account()) return;
  if (parseRoute().name !== "home" || document.visibilityState !== "visible") return;
  if (Date.now() - (account()?.lastSync || 0) < TV_SYNC_MS) return;
  refreshFromAccount();
}
window.addEventListener("hashchange", () => setTimeout(tvSyncIfStale, 800));
setInterval(() => {
  if (Date.now() - lastRemoteKey > 20000) tvSyncIfStale();
}, TV_SYNC_MS);

// The phone and iPad do the same while open on a browsing screen (not while
// playing), every two minutes, so one left open next to the other catches up
// without being closed and opened again.
const TOUCH_SYNC_MS = 2 * 60 * 1000;
const TOUCH_SYNC_ROUTES = new Set(["home", "library", "calendar", "live", "profile"]);
function touchSyncIfStale() {
  if (isTvMode() || !launchTasksDone || !store.activeProfileId || !account()) return;
  if (!TOUCH_SYNC_ROUTES.has(parseRoute().name) || document.visibilityState !== "visible") return;
  if (Date.now() - (account()?.lastSync || 0) < TOUCH_SYNC_MS) return;
  refreshFromAccount();
}
window.addEventListener("hashchange", () => setTimeout(touchSyncIfStale, 800));
setInterval(touchSyncIfStale, 30 * 1000);

// Coming back to the app (Home Screen apps stay open in the background for
// days): sync again so it matches the other devices.
const RESUME_SYNC_MS = 30 * 1000;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !launchTasksDone || !store.activeProfileId) return;
  if (parseRoute().name === "play") return;
  const last = account()?.lastSync || 0;
  if (Date.now() - last > RESUME_SYNC_MS) refreshFromAccount();
});

// Once per launch, after a profile is active.
let launchTasksDone = false;
function runLaunchTasks() {
  if (launchTasksDone) return;
  launchTasksDone = true;
  if (parseRoute().name !== "play") setTimeout(offerResume, 600);
  // Signed in to Nuvio: refresh from the account once per launch.
  if (account()) setTimeout(refreshFromAccount, 1500);
  setTimeout(() => {
    refreshEpisodeNews().catch(() => {});
    checkReleaseAlerts();
  }, 3000);
  if (!account()) setTimeout(() => runAutoLibrary().catch(() => {}), 4000);
  syncPushShows({ delay: 8000 });
  // On the TV: play what the iPad sends with Play on TV.
  startCastReceiver();
  // On the iPad and phone: show what the TV is playing, to continue here.
  startHandoffWatch();
}

// "New episode" count on the Library tab.
function updateNewsBadge() {
  setTabBadge("library", store.activeProfileId ? newEpisodeList().length : 0);
}
window.addEventListener("nuvio:news", updateNewsBadge);
window.addEventListener("nuvio:pref", (event) => {
  if (event.detail?.key !== "lib.newBadges") return;
  if (event.detail.value) refreshEpisodeNews().catch(() => {});
  updateNewsBadge();
});
// A show saved or an episode watched: update the badge, and look up shows
// that were just added.
let newsTimer = null;
window.addEventListener("nuvio:data", (event) => {
  const kind = event.detail?.kind;
  if (kind !== "library" && kind !== "watched") return;
  clearTimeout(newsTimer);
  newsTimer = setTimeout(() => {
    updateNewsBadge();
    if (kind === "library" && launchTasksDone) refreshEpisodeNews().catch(() => {});
  }, 1500);
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !launchTasksDone || !store.activeProfileId) return;
  refreshEpisodeNews().catch(() => {});
});

// Tapping a notification while the app is open: go to that show.
navigator.serviceWorker?.addEventListener("message", (event) => {
  const hash = String(event.data?.hash || "");
  if (/^#\/[\w/.%-]*$/.test(hash)) location.hash = hash;
});

// New versions: check whenever the app comes back to the front, and once a new
// version has taken over, reload into it. Not mid-film or mid-download: then
// it waits until the player is closed and nothing is downloading.
function keepUpToDate() {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  let hadVersion = !!sw.controller;
  let waiting = false;
  const safe = () => parseRoute().name !== "play" && !downloadsSummary().running;
  const reloadWhenSafe = () => {
    if (!waiting) return;
    if (safe()) location.reload();
  };
  sw.addEventListener("controllerchange", () => {
    if (!hadVersion) {
      hadVersion = true; // first install, nothing old to replace
      return;
    }
    waiting = true;
    reloadWhenSafe();
  });
  window.addEventListener("hashchange", () => setTimeout(reloadWhenSafe, 300));
  window.addEventListener("nuvio:downloads", reloadWhenSafe);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    sw.getRegistration()
      .then((reg) => reg?.update())
      .catch(() => {});
    reloadWhenSafe();
  });
}

setupAppMode();
keepUpToDate();
mountDownloadChip({
  hiddenOn: () => ["play", "downloads"].includes(parseRoute().name),
  open: () => navigate("downloads")
});
boot();
