// Stats: how much you watch, what, and when. Counted by the player as you
// watch, on each device; a Nuvio account's devices are added up (companionSync.js).
import { h, icon, img, fill } from "../dom.js";
import { store } from "../store.js";
import { back } from "../router.js";
import { summarize, formatDuration } from "../smartCore.js";
import { watchLog, statsEnabled } from "../smart.js";
import { aiEnabled, getSummary } from "../services/ai.js";

function tile(label, value, sub) {
  return h(
    "div.stat-tile",
    {},
    h("div.stat-label", {}, label),
    h("div.stat-value", {}, value),
    sub ? h("div.stat-sub", {}, sub) : null
  );
}

function card(title, ...children) {
  return h("section.stat-card", {}, h("h2.stat-card-title", {}, title), ...children);
}

function dayBars(last14) {
  const max = Math.max(60, ...last14.map((d) => d.seconds));
  return h(
    "div.stat-bars",
    { role: "img", "aria-label": "Minutes watched on each of the last 14 days" },
    last14.map((d) => {
      const date = new Date(`${d.day}T12:00:00`);
      return h(
        "div.stat-bar",
        { title: `${d.day}: ${formatDuration(d.seconds)}` },
        h("span.stat-bar-fill", { style: { height: `${Math.round((d.seconds / max) * 100)}%` } }),
        h("span.stat-bar-label", {}, date.toLocaleDateString(undefined, { weekday: "narrow" }))
      );
    })
  );
}

function shareRows(rows) {
  return h(
    "div.stat-shares",
    {},
    rows.map((r) =>
      h(
        "div.stat-share",
        {},
        h("span.stat-share-name", {}, r.name),
        h(
          "span.stat-share-track",
          {},
          h("span.stat-share-fill", { style: { width: `${Math.round(r.share * 100)}%` } })
        ),
        h("span.stat-share-value", {}, r.value)
      )
    )
  );
}

function topShows(list) {
  return h(
    "div.stat-top",
    {},
    list.map((s) =>
      h(
        "div.stat-top-item",
        {},
        h(
          "div.stat-top-poster",
          {},
          s.poster ? img(s.poster, "poster-img", "") : null,
          h("span.poster-fallback", {}, s.name)
        ),
        h("div.stat-top-name", {}, s.name),
        h("div.stat-top-time", {}, formatDuration(s.seconds))
      )
    )
  );
}

function aiSummary(summary) {
  if (!aiEnabled() || summary.monthSeconds < 600) return null;
  const out = h("p.stat-ai-text");
  const button = h(
    "button.pill-button",
    {
      type: "button",
      onclick: async () => {
        button.disabled = true;
        out.textContent = "Thinking…";
        const busiest = [...summary.parts].sort((a, b) => b.seconds - a.seconds)[0];
        try {
          const text = await getSummary({
            weekMinutes: Math.round(summary.weekSeconds / 60),
            monthMinutes: Math.round(summary.monthSeconds / 60),
            episodes: summary.episodes30,
            movies: summary.movies30,
            streak: summary.streak,
            top: summary.topShows.map((s) => s.name),
            genres: summary.genres.map((g) => g.name),
            busiest: busiest?.seconds ? busiest.name.toLowerCase() : ""
          });
          out.textContent = text || "No summary came back. Try again later.";
        } catch (err) {
          out.textContent = err?.message || "The AI couldn't be reached.";
        }
        button.disabled = false;
      }
    },
    icon("sparkle", 18),
    "Sum up my month"
  );
  return card("Your month in a sentence", button, out);
}

function body() {
  if (!statsEnabled())
    return h(
      "div.empty-card",
      {},
      h("div.empty-title", {}, "Stats are off"),
      h("div.empty-text", {}, "Turn them on in Settings, Media, Library & Stats.")
    );
  const summary = summarize({
    log: watchLog(),
    info: store.watchedInfo(),
    watched: store.watchedSet()
  });
  if (summary.allSeconds < 60)
    return h(
      "div.empty-card",
      {},
      icon("chart", 28),
      h("div.empty-title", {}, "Nothing counted yet"),
      h("div.empty-text", {}, "Watch time counts from now on. Come back after a few episodes.")
    );
  const totalParts = summary.parts.reduce((a, p) => a + p.seconds, 0) || 1;
  return h(
    "div.stat-body",
    {},
    h(
      "div.stat-tiles",
      {},
      tile("This week", formatDuration(summary.weekSeconds)),
      tile("Last 30 days", formatDuration(summary.monthSeconds)),
      tile("Finished", `${summary.episodes30}`, `episodes · ${summary.movies30} films, 30 days`),
      tile("Streak", `${summary.streak}`, summary.streak === 1 ? "day" : "days in a row")
    ),
    card("Last 14 days", dayBars(summary.last14)),
    summary.topShows.length ? card("Most watched this month", topShows(summary.topShows)) : null,
    summary.genres.length
      ? card(
          "Genres",
          shareRows(
            summary.genres.map((g) => ({
              name: g.name,
              share: g.share,
              value: `${Math.round(g.share * 100)}%`
            }))
          )
        )
      : null,
    card(
      "When you watch",
      shareRows(
        summary.parts.map((p) => ({
          name: p.name,
          share: p.seconds / totalParts,
          value: formatDuration(p.seconds)
        }))
      )
    ),
    aiSummary(summary),
    summary.trackingSince
      ? h(
          "p.page-note",
          {},
          `Counting since ${new Date(`${summary.trackingSince}T12:00:00`).toLocaleDateString()}. Signed in to your Nuvio account, your other devices count too.`
        )
      : null
  );
}

export function renderStats() {
  const content = h("div");
  const root = h(
    "div.screen.screen-stats",
    {},
    h(
      "button.round-button.glass.page-back",
      { type: "button", "aria-label": "Back", onclick: () => back("library") },
      icon("back", 26)
    ),
    h("header.page-header", {}, h("h1.page-title", {}, "Stats")),
    content
  );
  const draw = () => fill(content, body());
  draw();
  return { el: root, onShow: draw };
}
