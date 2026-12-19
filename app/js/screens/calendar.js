// Calendar: when new episodes of your shows come out. A month grid with the
// show's poster on each day an episode airs, and beside it (under it on a
// narrow screen) what's coming up, or the episodes of the day you picked.
// Aired episodes play (a downloaded one plays offline); upcoming ones open
// the show at that season.
import { h, icon, img, fill } from "../dom.js";
import { store } from "../store.js";
import { navigate } from "../router.js";
import { pageHeader, emptyState } from "../components.js";
import { pref, setPref } from "../prefs.js";
import { toast } from "../sheet.js";
import { episodeContext } from "./detail.js";
import { openStreams, startPlayback } from "./streams.js";
import { downloadFor, offlinePlayback } from "../downloads.js";
import {
  calendarEntries,
  calendarShows,
  refreshCalendar,
  calendarBusy
} from "../releaseCalendar.js";
import {
  dayKey,
  dayNoon,
  monthGrid,
  shiftMonth,
  groupByDay,
  upcoming,
  relativeDay,
  episodeState
} from "../calendarCore.js";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const VIEW_KEY = "nuvioTouch.calendarView";
const SOON_DAYS = 60;

const monthName = (year, month, style = "long") =>
  new Date(year, month, 1, 12).toLocaleDateString(undefined, { month: style });

function longDay(key) {
  return new Date(dayNoon(key)).toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long"
  });
}

function readView(now) {
  const today = new Date(now);
  const fallback = { year: today.getFullYear(), month: today.getMonth(), day: "" };
  try {
    const saved = JSON.parse(sessionStorage.getItem(VIEW_KEY) || "null");
    if (saved && Number.isInteger(saved.year) && Number.isInteger(saved.month))
      return { ...fallback, ...saved };
  } catch (_) {
    /* ignore */
  }
  return fallback;
}

function play(ep) {
  const download = downloadFor(ep.id);
  if (download) return startPlayback(offlinePlayback(download));
  const show = ep.show;
  openStreams(
    episodeContext(
      {
        type: "series",
        id: show.id,
        name: show.name,
        poster: show.poster,
        background: show.background,
        logo: show.logo,
        year: show.year
      },
      { id: ep.id, season: ep.season, episode: ep.episode, title: ep.title, thumbnail: ep.thumb }
    )
  );
}

function openEpisode(ep, state) {
  if (state === "upcoming")
    navigate(`detail/series/${encodeURIComponent(ep.show.id)}/${ep.season}`);
  else play(ep);
}

function stateChip(state, downloaded) {
  if (downloaded)
    return h("span.cal-ep-state.is-downloaded", {}, icon("downloadDone", 14), "Downloaded");
  if (state === "watched")
    return h("span.cal-ep-state.is-watched", {}, icon("check", 14), "Watched");
  if (state === "new") return h("span.cal-ep-state.is-new", {}, "New");
  return null;
}

function episodeRow(ep, now, watched) {
  const state = episodeState(ep, { now, watched });
  const downloaded = !!downloadFor(ep.id);
  const label = `S${ep.season} E${ep.episode}`;
  const thumb = ep.thumb || ep.show.background || ep.show.poster;
  return h(
    "button.cal-ep",
    {
      type: "button",
      class: `is-${state}`,
      onclick: () => openEpisode(ep, state),
      dataset: { ep: ep.id },
      "aria-label": `${ep.show.name}, ${label}${ep.title ? `, ${ep.title}` : ""}${
        state === "upcoming" ? ", coming soon" : ""
      }`
    },
    h(
      "span.cal-ep-thumb",
      {},
      img(thumb, "cal-ep-img", ""),
      state === "upcoming" ? null : h("span.cal-ep-play", {}, icon("play", 18))
    ),
    h(
      "span.cal-ep-copy",
      {},
      h("span.cal-ep-top", {}, h("span.cal-ep-num", {}, label), stateChip(state, downloaded)),
      h("span.cal-ep-show", {}, ep.show.name),
      ep.title && !/^episode \d+$/i.test(ep.title) ? h("span.cal-ep-title", {}, ep.title) : null
    )
  );
}

function dayGroup(key, episodes, now, watched, { heading = true } = {}) {
  const rel = relativeDay(key, now);
  return h(
    "section.cal-day-group",
    { class: key === dayKey(now) ? "is-today" : "" },
    heading &&
      h(
        "h3.cal-day-title",
        {},
        h("span", {}, longDay(key)),
        rel ? h("span.cal-day-rel", {}, rel) : null
      ),
    episodes.map((ep) => episodeRow(ep, now, watched))
  );
}

export function renderCalendar() {
  let now = Date.now();
  const view = readView(now);
  const todayButton = h(
    "button.pill-button.is-ghost",
    { type: "button", "aria-label": "Go to today" },
    "Today"
  );
  const monthBar = h("div.cal-monthbar");
  const grid = h("div.cal-grid", { role: "grid" });
  const side = h("aside.cal-side");
  const foot = h("div.cal-foot");
  const body = h("div.cal-body", {}, h("div.cal-month", {}, monthBar, grid), side);
  const root = h("div.screen.screen-calendar", {}, pageHeader("Calendar", todayButton), body, foot);

  function remember() {
    try {
      sessionStorage.setItem(VIEW_KEY, JSON.stringify(view));
    } catch (_) {
      /* ignore */
    }
  }

  function go(delta) {
    Object.assign(view, shiftMonth(view, delta), { day: "" });
    remember();
    draw();
  }

  todayButton.onclick = () => {
    const today = new Date(Date.now());
    Object.assign(view, { year: today.getFullYear(), month: today.getMonth(), day: "" });
    remember();
    draw();
    grid.querySelector(".cal-cell.is-today")?.focus?.({ preventScroll: true });
  };

  function drawMonthBar() {
    const prev = shiftMonth(view, -1);
    const next = shiftMonth(view, 1);
    fill(
      monthBar,
      h(
        "button.cal-nav",
        {
          type: "button",
          onclick: () => go(-1),
          "aria-label": `Previous month, ${monthName(prev.year, prev.month)}`
        },
        icon("back", 22),
        h("span.cal-nav-label", {}, monthName(prev.year, prev.month, "short"))
      ),
      h(
        "div.cal-month-title",
        {},
        h("span.cal-year", {}, String(view.year)),
        h("span.cal-month-name", {}, monthName(view.year, view.month))
      ),
      h(
        "button.cal-nav.is-next",
        {
          type: "button",
          onclick: () => go(1),
          "aria-label": `Next month, ${monthName(next.year, next.month)}`
        },
        h("span.cal-nav-label", {}, monthName(next.year, next.month, "short")),
        icon("chevronRight", 22)
      )
    );
  }

  function drawGrid(byDay) {
    const today = dayKey(now);
    const head = h(
      "div.cal-weekdays",
      { role: "row" },
      WEEKDAYS.map((d) =>
        h(
          "span.cal-weekday",
          { role: "columnheader", "aria-label": d },
          h("span.cal-wd-long", {}, d),
          h("span.cal-wd-short", {}, d.slice(0, 3))
        )
      )
    );
    const weeks = monthGrid(view.year, view.month).map((week) =>
      h(
        "div.cal-week",
        { role: "row" },
        week.map((cell) => {
          if (!cell) return h("span.cal-cell.is-empty", { "aria-hidden": "true" });
          const eps = byDay.get(cell.key) || [];
          // One poster per show that day.
          const shows = [...new Map(eps.map((ep) => [ep.show.id, ep.show])).values()];
          const classes = [
            cell.key === today ? "is-today" : "",
            cell.key === view.day ? "is-selected" : "",
            eps.length ? "has-eps" : "",
            cell.key < today ? "is-past" : ""
          ]
            .filter(Boolean)
            .join(" ");
          const names = shows.map((s) => s.name).join(", ");
          return h(
            "button.cal-cell",
            {
              type: "button",
              role: "gridcell",
              class: classes,
              "aria-label": `${longDay(cell.key)}${eps.length ? `: ${eps.length} episode${eps.length === 1 ? "" : "s"}, ${names}` : ""}`,
              "aria-pressed": cell.key === view.day ? "true" : "false",
              onclick: () => {
                view.day = view.day === cell.key ? "" : cell.key;
                remember();
                drawSelection(byDay);
                drawSide(byDay);
              },
              dataset: { day: cell.key }
            },
            h("span.cal-date", {}, String(cell.day)),
            shows.length
              ? h(
                  "span.cal-posters",
                  {},
                  shows.slice(0, 2).map((s) => img(s.poster, "cal-poster", "")),
                  shows.length > 2 ? h("span.cal-more", {}, `+${shows.length - 2}`) : null
                )
              : null,
            eps.length
              ? h(
                  "span.cal-dot",
                  { "aria-hidden": "true" },
                  eps.length > 1 ? String(eps.length) : ""
                )
              : null
          );
        })
      )
    );
    fill(grid, head, weeks);
  }

  function drawSelection() {
    grid.querySelectorAll(".cal-cell[data-day]").forEach((cell) => {
      const on = cell.dataset.day === view.day;
      cell.classList.toggle("is-selected", on);
      cell.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function drawSide(byDay) {
    const watched = store.watchedSet();
    const today = new Date(now);
    const isThisMonth = view.year === today.getFullYear() && view.month === today.getMonth();
    let title;
    let groups;
    let empty;
    if (view.day) {
      title = longDay(view.day);
      const eps = byDay.get(view.day) || [];
      groups = eps.length ? [[view.day, eps]] : [];
      empty = `Nothing from your shows on ${longDay(view.day)}.`;
    } else if (isThisMonth) {
      title = "Coming up";
      groups = [...groupByDay(upcoming([...byDay.values()].flat(), { now, days: SOON_DAYS }))];
      empty = "No new episodes of your shows are dated yet.";
    } else {
      title = monthName(view.year, view.month);
      const prefix = `${view.year}-${String(view.month + 1).padStart(2, "0")}-`;
      groups = [...byDay.entries()].filter(([key]) => key.startsWith(prefix));
      empty = `Nothing from your shows in ${monthName(view.year, view.month)}.`;
    }
    fill(
      side,
      h(
        "div.cal-side-head",
        {},
        h(
          "h2.cal-side-title",
          {},
          title,
          view.day && relativeDay(view.day, now)
            ? h("span.cal-day-rel", {}, ` · ${relativeDay(view.day, now)}`)
            : null
        ),
        view.day
          ? h(
              "button.cal-side-clear",
              {
                type: "button",
                onclick: () => {
                  view.day = "";
                  remember();
                  drawSelection();
                  drawSide(byDay);
                }
              },
              isThisMonth ? "Show coming up" : "Show the month"
            )
          : calendarBusy()
            ? h("span.spinner.is-small", { "aria-label": "Checking your shows" })
            : null
      ),
      groups.length
        ? groups.map(([key, eps]) => dayGroup(key, eps, now, watched, { heading: !view.day }))
        : h("p.cal-side-empty", {}, calendarBusy() ? "Checking your shows…" : empty)
    );
  }

  function drawFoot() {
    if (pref("notif.episodes", false)) {
      fill(foot);
      return;
    }
    fill(
      foot,
      h(
        "div.cal-alerts",
        {},
        icon("bell", 20),
        h(
          "span.cal-alerts-text",
          {},
          "Get a heads-up in Nuvio when one of these episodes comes out."
        ),
        h(
          "button.pill-button.is-ghost",
          {
            type: "button",
            onclick: () => {
              setPref("notif.episodes", true);
              toast("New episode alerts are on");
              drawFoot();
            }
          },
          "Turn on alerts"
        )
      )
    );
  }

  // Which day or episode has focus (the TV remote), to put it back after a
  // redraw.
  function focusedKey() {
    const el = document.activeElement;
    if (!el || !root.contains(el)) return null;
    if (el.dataset?.day) return `[data-day="${el.dataset.day}"]`;
    if (el.dataset?.ep) return `.cal-ep[data-ep="${CSS.escape(el.dataset.ep)}"]`;
    if (el.classList.contains("cal-nav"))
      return el.classList.contains("is-next") ? ".cal-nav.is-next" : ".cal-nav:not(.is-next)";
    return null;
  }

  function draw() {
    const focus = focusedKey();
    paint();
    if (focus) root.querySelector(focus)?.focus?.({ preventScroll: true });
  }

  function paint() {
    now = Date.now();
    const shows = calendarShows();
    if (!shows.length) {
      body.hidden = true;
      fill(
        foot,
        emptyState(
          "No shows to follow yet",
          "Save a series to your Library, or start watching one, and its new episodes show up here.",
          "calendar"
        )
      );
      todayButton.hidden = true;
      return;
    }
    body.hidden = false;
    todayButton.hidden = false;
    const byDay = groupByDay(calendarEntries());
    drawMonthBar();
    drawGrid(byDay);
    drawSide(byDay);
    drawFoot();
  }

  const redraw = () => draw();
  // Downloads report progress many times a second: redraw only when the set
  // of finished downloads changes.
  let doneKey = "";
  const finishedKey = () =>
    calendarEntries()
      .filter((ep) => downloadFor(ep.id))
      .map((ep) => ep.id)
      .join(",");
  const onDownloads = () => {
    const key = finishedKey();
    if (key === doneKey) return;
    doneKey = key;
    draw();
  };
  const onData = (event) => {
    const kind = event.detail?.kind;
    if (kind === "library" || kind === "watched" || kind === "progress") {
      draw();
      refreshCalendar().catch(() => {});
    }
  };
  window.addEventListener("nuvio:calendar", redraw);
  window.addEventListener("nuvio:downloads", onDownloads);
  window.addEventListener("nuvio:data", onData);

  return {
    el: root,
    onShow() {
      doneKey = finishedKey();
      draw();
      refreshCalendar()
        .catch(() => {})
        .finally(draw);
    },
    destroy() {
      window.removeEventListener("nuvio:calendar", redraw);
      window.removeEventListener("nuvio:downloads", onDownloads);
      window.removeEventListener("nuvio:data", onData);
    }
  };
}
