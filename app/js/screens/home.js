import { h, icon, img, prefersReducedMotion, fill, safeImageUrl, tvImageUrl } from "../dom.js";
import { listCatalogs, fetchCatalog, typeLabel } from "../addons.js";
import { store } from "../store.js";
import { navigate } from "../router.js";
import { posterCard, rowSection, skeletonPosters, cwCard, openDetail } from "../components.js";
import { resumeEntry, openStreams } from "./streams.js";
import { pref, setPref } from "../prefs.js";
import { account, syncProblem, CLOUD_PREFIX } from "../services/nuvioAccount.js";
import { openSignIn, runDownload } from "../signin.js";
import { collectionSections } from "./collections.js";
import { fetchRatings } from "../services/mdblist.js";
import { openSheet, optionList, toast } from "../sheet.js";
import { isHidden } from "../smartCore.js";
import { picksSection } from "./picks.js";

const HERO_COUNT = 8;
const HERO_INTERVAL_MS = 8000;

function heroMeta(item) {
  const parts = [
    typeLabel(item.type).replace(/s$/, "") || "",
    (item.genres || [])[0],
    item.runtime,
    item.year
  ].filter(Boolean);
  return parts.join(" • ");
}

function buildHero(items) {
  let index = 0;
  let timer = null;
  const layers = [h("div.hero-layer"), h("div.hero-layer")];
  let front = 0;
  const logoSlot = h("div.hero-logo-slot");
  const meta = h("div.hero-meta");
  const badges = h("div.hero-badges");
  const synopsis = h("p.hero-synopsis");
  const dots = h("div.hero-dots", { role: "tablist" });
  const copy = h("div.hero-copy", {}, logoSlot, meta, badges, synopsis, dots);
  const hero = h(
    "section.hero",
    { onclick: () => openDetail(items[index]) },
    ...layers,
    h("div.hero-shade"),
    copy
  );

  items.forEach((_, i) =>
    dots.append(
      h("button.hero-dot", {
        type: "button",
        "aria-label": `Show item ${i + 1}`,
        onclick: (event) => {
          event.stopPropagation();
          show(i);
          restart();
        }
      })
    )
  );

  function setLogo(item) {
    const fallback = h("div.hero-title", {}, item.name);
    if (!item.logo) return fill(logoSlot, fallback);
    const logo = img(item.logo, "hero-logo", item.name);
    logo.loading = "eager";
    logo.addEventListener("error", () => fill(logoSlot, fallback), { once: true });
    fill(logoSlot, logo);
  }

  function show(i) {
    index = (i + items.length) % items.length;
    const item = items[index];
    const bgUrl = tvImageUrl(safeImageUrl(item.background), "backdrop");
    // Decode the next backdrop off the main thread before fading to it, so
    // the swap never stalls scrolling.
    const shown = index;
    const swap = () => {
      if (shown !== index) return;
      const back = layers[1 - front];
      back.style.backgroundImage = bgUrl ? `url("${bgUrl.replace(/"/g, "%22")}")` : "";
      back.classList.add("is-front");
      layers[front].classList.remove("is-front");
      front = 1 - front;
    };
    if (bgUrl) {
      const pre = new Image();
      pre.src = bgUrl;
      (pre.decode ? pre.decode() : Promise.resolve()).then(swap, swap);
    } else swap();
    setLogo(item);
    meta.textContent = heroMeta(item);
    fill(
      badges,
      item.imdbRating
        ? h(
            "span.imdb-chip",
            {},
            h("span.imdb-mark", {}, "IMDb"),
            h("span.imdb-score", {}, item.imdbRating)
          )
        : null
    );
    if (pref("mdb.hero", false)) {
      const shown = index;
      fetchRatings(item.type, item.id).then((ratings) => {
        if (shown !== index || !ratings.length) return;
        fill(
          badges,
          ratings
            .slice(0, 4)
            .map((r) =>
              r.source === "imdb"
                ? h(
                    "span.imdb-chip",
                    {},
                    h("span.imdb-mark", {}, "IMDb"),
                    h("span.imdb-score", {}, r.value)
                  )
                : h(
                    "span.rating-chip",
                    {},
                    h("span.rating-source", {}, r.label),
                    h("span.rating-value", {}, r.value)
                  )
            )
        );
      });
    }
    synopsis.textContent = item.description || "";
    dots
      .querySelectorAll(".hero-dot")
      .forEach((dot, d) => dot.classList.toggle("is-active", d === index));
  }

  // While the page is being scrolled, a backdrop swap would composite two
  // full-screen layers mid-flick; wait for the scroll to settle instead.
  let scrollSettle = null;
  let scrolling = false;
  const onPageScroll = () => {
    scrolling = true;
    clearTimeout(scrollSettle);
    scrollSettle = setTimeout(() => (scrolling = false), 350);
  };
  window.addEventListener("scroll", onPageScroll, { passive: true });
  // On the TV the remote moves focus without always scrolling: a key press
  // also holds the carousel, so a backdrop swap never lands mid-move.
  const onKey = () => {
    scrolling = true;
    clearTimeout(scrollSettle);
    scrollSettle = setTimeout(() => (scrolling = false), 2500);
  };
  // Capture phase: tv.js handles the remote's keys while capturing and stops
  // them there, so a bubbling listener never hears them.
  window.addEventListener("keydown", onKey, { capture: true, passive: true });

  // The carousel rests while it's scrolled out of view, while Home isn't the
  // page on screen (Home is kept when you leave it) and while the app is
  // hidden. Coming back to the app doesn't wake a hero that's out of view.
  let inView = true;
  function restart() {
    clearInterval(timer);
    if (inView && !document.hidden && !prefersReducedMotion() && items.length > 1)
      timer = setInterval(() => {
        if (!scrolling && hero.isConnected) show(index + 1);
      }, HERO_INTERVAL_MS);
  }
  const visibility =
    "IntersectionObserver" in window
      ? new IntersectionObserver((entries) => {
          inView = entries[entries.length - 1].isIntersecting;
          restart();
        })
      : null;
  visibility?.observe(hero);
  const onHidden = () => restart();
  document.addEventListener("visibilitychange", onHidden);

  // Horizontal swipe changes the item.
  let startX = null;
  let swipedAt = 0;
  hero.addEventListener("touchstart", (e) => (startX = e.touches[0].clientX), { passive: true });
  hero.addEventListener("touchend", (e) => {
    if (startX === null) return;
    const dx = (e.changedTouches[0]?.clientX ?? startX) - startX;
    startX = null;
    if (Math.abs(dx) > 50) {
      show(index + (dx < 0 ? 1 : -1));
      restart();
      swipedAt = Date.now();
    }
  });
  hero.addEventListener(
    "click",
    (e) => {
      // A swipe also ends with a click; don't open the title for it.
      if (Date.now() - swipedAt < 400) e.stopImmediatePropagation();
    },
    true
  );

  show(0);
  restart();
  return {
    el: hero,
    stop: () => {
      clearInterval(timer);
      clearTimeout(scrollSettle);
      visibility?.disconnect();
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("scroll", onPageScroll);
      window.removeEventListener("keydown", onKey, { capture: true });
    }
  };
}

function heroSkeleton() {
  return h(
    "section.hero.is-loading",
    {},
    h(
      "div.hero-copy",
      {},
      h("div.skel-block.shimmer", { style: { width: "320px", height: "90px" } }),
      h("div.skel-line.shimmer", { style: { width: "260px" } }),
      h("div.skel-line.shimmer", { style: { width: "520px" } })
    )
  );
}

function airsIn(ms) {
  const days = Math.ceil(ms / 86400000);
  if (days <= 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `in ${days} Days`;
}

function openEntry({ kind, upcoming, airDate, isNew, updatedAt, released, ...entry }) {
  if (kind === "next" && upcoming) navigate(`detail/series/${encodeURIComponent(entry.metaId)}`);
  else if (kind === "next") openStreams(entry);
  else resumeEntry(entry);
}

// Continue Watching = in-progress items plus Next Up episodes.
// Sort: default (most recent first), streaming (in progress first, then Next
// Up), split (unaired Next Up episodes get their own "Upcoming" row).
// The options sheet for a Continue Watching card (the "..." button or a
// long press).
function cwOptions(entry, redraw) {
  const isShow = entry.season != null && entry.season !== "";
  const sheet = openSheet({
    title: entry.name,
    content: optionList(
      [
        { value: "remove", label: "Remove from Continue Watching" },
        { value: "open", label: isShow ? "Go to show" : "Go to movie" }
      ],
      {
        onSelect: (value) => {
          sheet.close();
          if (value === "remove") {
            store.hideFromContinueWatching(entry);
            redraw();
            toast(`Removed ${entry.name} from Continue Watching`);
          } else {
            openDetail({
              id: entry.metaId || entry.videoId,
              type: entry.type || (isShow ? "series" : "movie"),
              poster: entry.poster
            });
          }
        }
      }
    )
  });
}

function continueWatchingRows(redraw = () => {}) {
  if (!pref("cw.show", true)) return [];
  const progress = store.continueWatching().map((e) => ({ ...e, kind: "progress" }));
  const inProgressSeries = new Set(
    progress.filter((e) => e.season != null && e.season !== "").map((e) => e.metaId)
  );
  const showUnaired = !!pref("cw.unaired", false);
  const now = Date.now();
  const hidden = store.cwHidden();
  const nextUp = Object.values(store.nextUpMap())
    .filter((e) => !inProgressSeries.has(e.metaId))
    .filter((e) => !isHidden(e, hidden))
    .map((e) => {
      const air = new Date(e.released || "").getTime();
      const upcoming = Number.isFinite(air) && air > now;
      return {
        ...e,
        kind: "next",
        upcoming,
        airDate: upcoming ? airsIn(air - now) : "",
        isNew: !upcoming && Number.isFinite(air) && now - air < 7 * 86400000
      };
    })
    .filter((e) => showUnaired || !e.upcoming);
  const sort = pref("cw.sort", "default");
  const byRecent = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);
  let main;
  let upcoming = [];
  if (sort === "streaming")
    main = [
      ...progress.sort(byRecent),
      ...nextUp.filter((e) => !e.upcoming).sort(byRecent),
      ...nextUp.filter((e) => e.upcoming)
    ];
  else if (sort === "split") {
    main = [...progress, ...nextUp.filter((e) => !e.upcoming)].sort(byRecent);
    upcoming = nextUp
      .filter((e) => e.upcoming)
      .sort((a, b) => String(a.released).localeCompare(String(b.released)));
  } else main = [...progress, ...nextUp].sort(byRecent);
  const out = [];
  const style = pref("cw.style", "card");
  for (const [title, entries] of [
    ["Continue Watching", main.slice(0, 20)],
    ["Upcoming", upcoming.slice(0, 20)]
  ]) {
    if (!entries.length) continue;
    const { section, track } = rowSection(title, { className: `row-cw is-${style}` });
    entries.forEach((entry) =>
      track.append(cwCard(entry, openEntry, { onMore: (e) => cwOptions(e, redraw) }))
    );
    out.push(section);
  }
  return out;
}

// A short note above Continue Watching when this device isn't in step with
// the others on the Nuvio account, with the one step that fixes it.
function syncNote(redraw) {
  const profileId = String(store.activeProfileId || "");
  const onCloud = profileId.startsWith(CLOUD_PREFIX);
  const hasCloud = store.profiles().some((p) => String(p.id).startsWith(CLOUD_PREFIX));
  const problem = syncProblem();
  let text = "";
  let action = null;
  if (problem === "signed-out") {
    if (pref("device.syncNoteOff", false)) return null;
    text = "Sign in with Nuvio to keep this device in step with your others.";
    action = ["Sign in", () => openSignIn({ onDone: () => navigate("profiles") })];
  } else if (hasCloud && !onCloud) {
    text = "This profile is only on this device, so it doesn't sync. Your Nuvio profiles do.";
    action = ["Switch profile", () => navigate("profiles")];
  } else if (problem === "sign-in") {
    text = "Nuvio stopped syncing on this device. Sign in again to catch up.";
    action = ["Sign in", () => openSignIn({ onDone: redraw })];
  } else if (problem === "failing" && onCloud) {
    const why = account()?.lastSyncError || "no answer";
    text = `Nuvio couldn't sync on this device lately (${why}).`;
    action = ["Try again", () => runDownload().then(redraw)];
  } else {
    return null;
  }
  const buttons = [h("button.pill-button", { type: "button", onclick: action[1] }, action[0])];
  if (problem === "signed-out")
    buttons.push(
      h(
        "button.pill-button.is-ghost",
        {
          type: "button",
          onclick: () => {
            setPref("device.syncNoteOff", true);
            redraw();
          }
        },
        "Not now"
      )
    );
  return h(
    "div.sync-note",
    {},
    icon("refresh", 20),
    h("div.sync-note-text", {}, text),
    h("div.sync-note-actions", {}, ...buttons)
  );
}

export function renderHome() {
  const root = h("div.screen.screen-home");
  const heroSlot = h("div.hero-slot", {}, heroSkeleton());
  const cwSlot = h("div");
  const picksSlot = h("div");
  const rows = h("div.rows");
  // Collections: pinned ones above the catalog rows, the rest below.
  const pinnedCollections = h("div.collection-rows", {}, collectionSections({ pinned: true }));
  const otherCollections = h("div.collection-rows", {}, collectionSections({ pinned: false }));
  const noteSlot = h("div");
  root.append(heroSlot, noteSlot, cwSlot, picksSlot, pinnedCollections, rows, otherCollections);
  const drawNote = () => fill(noteSlot, syncNote(drawNote));
  drawNote();
  const drawCw = () => fill(cwSlot, ...continueWatchingRows(drawCw));
  picksSection()
    .then((section) => section && fill(picksSlot, section))
    .catch(() => {});
  let hero = null;
  let destroyed = false;

  const observer =
    "IntersectionObserver" in window
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              observer.unobserve(entry.target);
              entry.target.__load?.();
            }
          },
          { rootMargin: "1200px 0px" }
        )
      : null;

  const showHero = !!pref("home.showHero", true);
  const hiddenCatalogs = new Set(pref("home.hiddenCatalogs", []));
  const heroCatalogs = pref("home.heroCatalogs", null);
  const hideUnreleased = !!pref("home.hideUnreleased", false);
  const showType = !!pref("home.catalogType", true);
  const thisYear = new Date().getFullYear();
  if (!showHero) fill(heroSlot);

  listCatalogs()
    .then((all) => {
      const catalogs = all.filter((entry) => !hiddenCatalogs.has(entry.key));
      if (!catalogs.length) {
        fill(heroSlot);
        rows.append(
          h(
            "div.empty-card",
            {},
            icon("puzzle", 28),
            h("div.empty-title", {}, "No catalogs yet"),
            h("div.empty-text", {}, "Add an add-on in Profile → Add-ons to fill Home."),
            h(
              "button.pill-button",
              { type: "button", onclick: () => navigate("addons") },
              "Manage add-ons"
            )
          )
        );
        return;
      }
      catalogs.forEach((entry, i) => {
        const base = entry.catalog.name || entry.addon.manifest.name;
        const title = showType ? `${base} - ${typeLabel(entry.catalog.type)}` : base;
        const { section, track } = rowSection(title, {
          onMore: () => navigate(`search/${encodeURIComponent(entry.key)}`)
        });
        track.append(...skeletonPosters());
        rows.append(section);
        const load = () =>
          fetchCatalog(entry)
            .then((fetched) => {
              const items = hideUnreleased
                ? fetched.filter(
                    (item) => !(Number.parseInt(item.year || item.releaseInfo, 10) > thisYear)
                  )
                : fetched;
              if (!items.length) {
                section.remove();
                return;
              }
              const cards = items.slice(0, 30).map((item) => posterCard(item));
              // The first few are what's seen while scrolling past: fetch them
              // ahead instead of when they enter the screen.
              for (const card of cards.slice(0, 6)) {
                const image = card.querySelector("img");
                if (image) image.loading = "eager";
              }
              // Two batches, so a row filling in never blocks a whole frame.
              fill(track, ...cards.slice(0, 12));
              if (cards.length > 12) {
                const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 120));
                idle(() => track.append(...cards.slice(12)));
              }
              const heroAllowed = showHero && (!heroCatalogs || heroCatalogs.includes(entry.key));
              // Home may have been thrown away (a sync rebuilt it) before this row came.
              if (!hero && heroAllowed && !destroyed) {
                const heroItems = items.filter((item) => item.background).slice(0, HERO_COUNT);
                if (heroItems.length) {
                  hero = buildHero(heroItems);
                  fill(heroSlot, hero.el);
                }
              }
            })
            .catch(() => section.remove());
        if (i < 2 || !observer) load();
        else {
          section.__load = load;
          observer.observe(section);
        }
      });
    })
    .catch(() => fill(heroSlot));

  return {
    el: root,
    onShow() {
      drawNote();
      drawCw();
    },
    destroy() {
      destroyed = true;
      hero?.stop();
      observer?.disconnect();
    }
  };
}
