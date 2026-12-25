// Downloads: films and episodes saved on this device, to watch with no
// internet. Works offline (the app itself is kept by the service worker).
// The tab shows one card per show (or film); a show's card opens its
// episodes, grouped by season, where a finished episode plays on a tap.
import { h, icon, img, fill } from "../dom.js";
import { navigate, back } from "../router.js";
import { pageHeader, emptyState } from "../components.js";
import { openSheet, optionList, toast } from "../sheet.js";
import { startPlayback } from "./streams.js";
import { isStandalone } from "../install.js";
import {
  downloads,
  downloadsSupported,
  downloadsProblem,
  storageInfo,
  pauseDownload,
  resumeDownload,
  removeDownload,
  offlinePlayback,
  statusText,
  progressRatio,
  formatBytes,
  refreshDownloadSubtitles,
  replaceDownload,
  replaceUnplayable,
  unplayableDownloads,
  checkSavedFormats,
  deviceWord
} from "../downloads.js";
import { groupDownloads, groupProgress } from "../downloadsCore.js";

// "Subtitles: English, French" under a finished download.
function subtitleLine(entry) {
  if (entry.status !== "done") return null;
  const langs = entry.subtitleLangs || [];
  if (langs.length) return `Subtitles: ${langs.join(", ")}`;
  if (entry.builtInSubs === undefined && !entry.addonSubsAt) return null;
  return "No subtitles saved";
}

function openSubtitlesSheet(entry) {
  const langs = entry.subtitleLangs || [];
  const getAgain = h(
    "button.play-button",
    {
      type: "button",
      onclick: async () => {
        if (navigator.onLine === false) {
          toast("Connect to the internet to look for more subtitles.");
          return;
        }
        getAgain.disabled = true;
        getAgain.textContent = "Looking…";
        const count = await refreshDownloadSubtitles(entry.id);
        sheet.close();
        toast(count ? "Subtitles saved for offline." : "No subtitles found in your languages.");
      }
    },
    "Look for subtitles again"
  );
  const sheet = openSheet({
    title: "Subtitles for offline",
    content: h(
      "div.form",
      {},
      h(
        "p.form-hint",
        {},
        langs.length
          ? `Saved with this download: ${langs.join(", ")}. They work with no internet; pick them from the subtitles button in the player.`
          : "None saved yet. Nuvio saves subtitles in your languages (Settings, Subtitles) and the ones built into the video file."
      ),
      entry.pictureSubs
        ? h(
            "p.form-hint",
            {},
            "This file also has picture subtitles, which can't be shown in the app."
          )
        : null,
      h("div.form-actions", {}, getAgain)
    )
  });
}

function confirmDelete(entry) {
  const sheet = openSheet({
    title: "Delete this download?",
    content: h(
      "div.form",
      {},
      h(
        "p.form-hint",
        {},
        `${titleOf(entry)}${entry.received ? ` frees ${formatBytes(entry.received)}` : ""}. You can download it again when you're online.`
      ),
      h(
        "div.form-actions",
        {},
        h("button.pill-button", { type: "button", onclick: () => sheet.close() }, "Keep"),
        h(
          "button.play-button.is-danger",
          {
            type: "button",
            onclick: () => {
              sheet.close();
              removeDownload(entry.id);
            }
          },
          "Delete"
        )
      )
    )
  });
}

function titleOf(entry) {
  return isEpisode(entry)
    ? `${entry.name} · S${entry.season} E${entry.episode}`
    : entry.name || "Video";
}

function isEpisode(entry) {
  return entry.season != null && entry.season !== "";
}

const isRunning = (entry) => entry.status === "downloading" || entry.status === "queued";

function sizeOf(entry) {
  return entry.status === "done" ? entry.total || entry.received || 0 : entry.received || 0;
}

function play(entry) {
  startPlayback(offlinePlayback(entry));
}

function actionButton(name, labelText, onClick, cls = "") {
  return h(
    `button.download-action${cls}`,
    {
      type: "button",
      "aria-label": labelText,
      onclick: (event) => {
        event.stopPropagation();
        onClick();
      }
    },
    icon(name, 22)
  );
}

// --- Cards: one per show or film ----------------------------------------------

// "3 episodes · 1.9 GB" under a card, or the film's year and size.
function cardLine(group) {
  const size = group.items.reduce((sum, e) => sum + sizeOf(e), 0);
  const first = group.items[0];
  const lead = group.isShow
    ? `${group.items.length} episode${group.items.length === 1 ? "" : "s"}`
    : first.year || "Film";
  return size ? `${lead} · ${formatBytes(size)}` : lead;
}

// The badge over the poster while something in the group isn't finished.
function cardBadge(group) {
  const progress = groupProgress(group.items);
  if (!progress.pending) return "";
  if (progress.downloading) return `Downloading ${Math.floor(progress.ratio * 100)}%`;
  if (progress.failed) return "Stopped";
  if (progress.queued) return "Waiting";
  return "Paused";
}

function openGroup(group) {
  const only = group.items[0];
  // A finished film plays straight away; anything else opens its own page.
  if (!group.isShow && group.items.length === 1 && only.status === "done") return play(only);
  navigate(`downloads/${encodeURIComponent(group.key)}`);
}

function confirmDeleteGroup(group) {
  const size = group.items.reduce((sum, e) => sum + (e.received || 0), 0);
  const what = group.isShow
    ? `all ${group.items.length} downloaded episode${group.items.length === 1 ? "" : "s"} of ${group.name}`
    : group.name;
  const sheet = openSheet({
    title: group.isShow ? "Delete this show's downloads?" : "Delete this download?",
    content: h(
      "div.form",
      {},
      h(
        "p.form-hint",
        {},
        `This deletes ${what}${size ? ` and frees ${formatBytes(size)}` : ""}. You can download again when you're online.`
      ),
      h(
        "div.form-actions",
        {},
        h("button.pill-button", { type: "button", onclick: () => sheet.close() }, "Keep"),
        h(
          "button.play-button.is-danger",
          {
            type: "button",
            onclick: () => {
              sheet.close();
              group.items.forEach((e) => removeDownload(e.id));
            }
          },
          "Delete"
        )
      )
    )
  });
}

function groupOptions(group) {
  const unfinished = group.items.filter((e) => e.status !== "done");
  const options = [];
  if (group.isShow || group.items.length > 1)
    options.push({ value: "open", label: group.isShow ? "See episodes" : "Open" });
  const firstDone = group.items.find((e) => e.status === "done");
  if (firstDone)
    options.push({ value: "play", label: group.isShow ? "Play first ready episode" : "Play" });
  if (unfinished.some(isRunning)) options.push({ value: "pause", label: "Pause downloads" });
  if (unfinished.some((e) => e.status === "paused" || e.status === "failed"))
    options.push({ value: "resume", label: "Resume downloads" });
  options.push({
    value: "delete",
    label: group.isShow ? "Delete all episodes" : "Delete download"
  });
  const sheet = openSheet({
    title: group.name,
    content: optionList(options, {
      onSelect: (value) => {
        sheet.close();
        if (value === "open") navigate(`downloads/${encodeURIComponent(group.key)}`);
        else if (value === "play") play(firstDone);
        else if (value === "pause")
          unfinished.filter(isRunning).forEach((e) => pauseDownload(e.id));
        else if (value === "resume")
          unfinished
            .filter((e) => e.status === "paused" || e.status === "failed")
            .forEach((e) => resumeDownload(e.id));
        else if (value === "delete") confirmDeleteGroup(group);
      }
    })
  });
}

function downloadCard(group) {
  const first = group.items[0];
  const badge = h("span.poster-badge.download-badge");
  const bar = h("span.download-card-bar", {}, h("span.download-card-fill"));
  const line = h("div.poster-year");
  const card = h(
    "div.poster-card.download-card",
    {},
    h(
      "button.download-card-open",
      { type: "button", "aria-label": group.name, onclick: () => openGroup(group) },
      h(
        "span.poster-frame",
        {},
        first.poster ? img(first.poster, "poster-img", "") : null,
        h("span.poster-fallback", {}, group.name),
        badge,
        bar,
        !group.isShow && first.status === "done"
          ? h("span.download-card-play", {}, icon("play", 22))
          : null
      ),
      h("span.poster-title", {}, group.name),
      line
    ),
    h(
      "button.download-card-more",
      {
        type: "button",
        "aria-label": `Options for ${group.name}`,
        onclick: () => groupOptions(group)
      },
      icon("more", 18)
    )
  );
  const update = (next) => {
    const text = cardBadge(next);
    badge.textContent = text;
    badge.hidden = !text;
    badge.classList.toggle("is-busy", text.startsWith("Downloading") || text === "Waiting");
    const progress = groupProgress(next.items);
    bar.hidden = !progress.pending;
    bar.firstChild.style.width = `${progress.ratio * 100}%`;
    line.textContent = cardLine(next);
    group = next;
  };
  update(group);
  return { el: card, update };
}

// --- One show's (or film's) page ----------------------------------------------

function episodeRow(entry) {
  const status = h("div.download-status");
  const subs = h("div.download-status.is-subs");
  const barFill = h("div.download-bar-fill");
  const bar = h("div.download-bar", {}, barFill);
  const actions = h("div.download-actions");
  const name = isEpisode(entry)
    ? `${entry.episode}. ${entry.episodeTitle || `Episode ${entry.episode}`}`
    : entry.name || "Video";
  const art = (isEpisode(entry) && entry.thumbnail) || entry.background || entry.poster;
  const rowEl = h(
    "div.download-row",
    {
      role: "button",
      tabindex: "0",
      onclick: () => entry.status === "done" && play(entry),
      onkeydown: (event) => {
        if ((event.key === "Enter" || event.key === " ") && entry.status === "done") {
          event.preventDefault();
          play(entry);
        }
      }
    },
    h(
      "span.download-art.is-wide",
      {},
      art ? img(art, "download-art-img", "") : icon("movie", 28),
      h("span.download-art-play", {}, icon("play", 22))
    ),
    h("div.download-copy", {}, h("div.download-title", {}, name), status, subs, bar),
    actions
  );
  const update = (next) => {
    entry = next;
    const done = entry.status === "done";
    rowEl.className = `download-row is-${entry.status}`;
    rowEl.setAttribute("aria-label", done ? `Play ${titleOf(entry)}` : titleOf(entry));
    status.textContent = statusText(entry);
    const subLine = subtitleLine(entry);
    fill(subs, subLine ? [icon("cc", 14), subLine] : null);
    subs.hidden = !subLine;
    bar.hidden = done;
    barFill.style.width = `${progressRatio(entry) * 100}%`;
  };
  // Buttons change only with the status; rebuilt then (not on every tick).
  let shownStatus = "";
  const updateAll = (next) => {
    update(next);
    const buttonsKey = `${entry.status}:${entry.unplayable || ""}`;
    if (shownStatus === buttonsKey) return;
    shownStatus = buttonsKey;
    const done = entry.status === "done";
    fillActions(
      actions,
      done && entry.unplayable
        ? actionButton(
            "refresh",
            "Download a version that plays",
            () => replaceOne(entry),
            ".is-primary"
          )
        : null,
      done && !entry.unplayable
        ? actionButton("play", "Play", () => play(entry), ".is-primary")
        : null,
      done ? actionButton("cc", "Subtitles", () => openSubtitlesSheet(entry)) : null,
      isRunning(entry) ? actionButton("pause", "Pause", () => pauseDownload(entry.id)) : null,
      entry.status === "paused" || entry.status === "failed"
        ? actionButton("refresh", "Resume", () => resumeDownload(entry.id))
        : null,
      actionButton("trash", "Delete", () => confirmDelete(entry))
    );
  };
  updateAll(entry);
  return { el: rowEl, update: updateAll };
}

function replaceOne(entry) {
  if (!replaceDownload(entry.id)) return;
  toast(
    navigator.onLine === false
      ? "It will download a version that plays when you're online."
      : "Downloading a version that plays."
  );
}

// Downloads in a format this device can't play: a note, and one tap to swap
// them all for versions that play.
function unplayableNote() {
  const bad = unplayableDownloads();
  if (!bad.length) return null;
  const kinds = [...new Set(bad.map((e) => e.unplayable.toUpperCase()))].join(" and ");
  return h(
    "div.downloads-note.is-warning",
    {},
    h(
      "p",
      {},
      `${bad.length} download${bad.length === 1 ? " is" : "s are"} ${kinds} video, which this device can't play. Nuvio can delete ${bad.length === 1 ? "it" : "them"} and download the smallest 1080p version that plays instead.`
    ),
    h(
      "button.pill-button",
      {
        type: "button",
        onclick: () => {
          const count = replaceUnplayable();
          if (count)
            toast(
              navigator.onLine === false
                ? "They'll download again when you're online."
                : `Downloading ${count} version${count === 1 ? "" : "s"} that play.`
            );
        }
      },
      icon("refresh", 18),
      bad.length === 1 ? "Replace it" : `Replace all ${bad.length}`
    )
  );
}

function fillActions(el, ...children) {
  fill(el, children.filter(Boolean));
}

function groupPage(key) {
  const back_ = h(
    "button.round-button.glass.page-back",
    { type: "button", "aria-label": "Back", onclick: () => back("downloads") },
    icon("back", 26)
  );
  const poster = h("div.downloads-show-poster");
  const title = h("h1.page-title.downloads-show-title");
  const line = h("p.downloads-show-line");
  const buttons = h("div.downloads-show-actions");
  const seasons = h("div.downloads-seasons");
  const el = h(
    "div.screen.screen-downloads.is-show",
    {},
    back_,
    h(
      "header.downloads-show-head",
      {},
      poster,
      h("div.downloads-show-copy", {}, title, line),
      buttons
    ),
    seasons
  );
  let shape = "";
  let rows = new Map();

  function draw() {
    const group = groupDownloads(downloads()).find((g) => g.key === key);
    if (!group) {
      // Everything here was deleted: back to the list.
      if (shape !== "gone") {
        shape = "gone";
        fill(
          seasons,
          emptyState("Nothing downloaded here", "These downloads were deleted.", "download")
        );
        setTimeout(() => back("downloads"), 600);
      }
      return;
    }
    const nextShape = group.items.map((e) => `${e.id}:${e.unplayable || ""}`).join("|");
    title.textContent = group.name;
    const progress = groupProgress(group.items);
    const size = group.items.reduce((sum, e) => sum + sizeOf(e), 0);
    const readyCount = group.items.filter((e) => e.status === "done").length;
    const parts = [];
    if (group.isShow)
      parts.push(
        readyCount === group.items.length
          ? `${readyCount} episode${readyCount === 1 ? "" : "s"} ready`
          : `${readyCount} of ${group.items.length} episodes ready`
      );
    if (size) parts.push(`${formatBytes(size)} on this device`);
    if (progress.downloading) parts.push(`downloading ${Math.floor(progress.ratio * 100)}%`);
    line.textContent = parts.join(" · ");
    const firstReady = group.items.find((e) => e.status === "done" && !e.unplayable);
    const pausable = group.items.filter(isRunning);
    const resumable = group.items.filter((e) => e.status === "paused" || e.status === "failed");
    const buttonsKey = [
      firstReady?.id,
      pausable.length > 1,
      resumable.length > 1,
      group.items.length
    ].join();
    if (buttons.dataset.key !== buttonsKey) {
      buttons.dataset.key = buttonsKey;
      fill(
        buttons,
        firstReady
          ? h(
              "button.pill-button",
              { type: "button", onclick: () => play(firstReady) },
              icon("play", 18),
              isEpisode(firstReady) ? `Play S${firstReady.season} E${firstReady.episode}` : "Play"
            )
          : null,
        pausable.length > 1
          ? h(
              "button.pill-button.is-ghost",
              {
                type: "button",
                onclick: () =>
                  downloads()
                    .filter((e) => (e.metaId || e.id) === key && isRunning(e))
                    .forEach((e) => pauseDownload(e.id))
              },
              icon("pause", 18),
              "Pause all"
            )
          : null,
        resumable.length > 1
          ? h(
              "button.pill-button.is-ghost",
              {
                type: "button",
                onclick: () =>
                  downloads()
                    .filter(
                      (e) =>
                        (e.metaId || e.id) === key &&
                        (e.status === "paused" || e.status === "failed")
                    )
                    .forEach((e) => resumeDownload(e.id))
              },
              icon("refresh", 18),
              "Resume all"
            )
          : null,
        h(
          "button.pill-button.is-ghost.is-danger",
          { type: "button", onclick: () => confirmDeleteGroup(group) },
          icon("trash", 18),
          group.isShow ? "Delete all" : "Delete"
        )
      );
    }
    if (nextShape !== shape) {
      shape = nextShape;
      const first = group.items[0];
      fill(poster, first.poster ? img(first.poster, "downloads-show-img", "") : icon("movie", 32));
      rows = new Map();
      const bySeason = new Map();
      for (const entry of group.items) {
        const s = isEpisode(entry) ? Number(entry.season) : null;
        if (!bySeason.has(s)) bySeason.set(s, []);
        bySeason.get(s).push(entry);
      }
      fill(
        seasons,
        [...bySeason].map(([season, list]) =>
          h(
            "section.downloads-season",
            {},
            season == null
              ? null
              : h("h2.downloads-season-title", {}, season === 0 ? "Specials" : `Season ${season}`),
            h(
              "div.downloads-list",
              {},
              list.map((entry) => {
                const r = episodeRow(entry);
                rows.set(entry.id, r);
                return r.el;
              })
            )
          )
        )
      );
    } else {
      for (const entry of group.items) rows.get(entry.id)?.update(entry);
    }
  }
  return { el, draw };
}

// --- The Downloads tab -------------------------------------------------------

function listPage() {
  const storageLine = h("p.downloads-storage");
  // Notes that stop downloads go above the cards; the rest go under them.
  const notes = h("div.downloads-notes");
  const footNotes = h("div.downloads-notes.is-foot");
  const content = h("div.downloads-content");
  const el = h(
    "div.screen.screen-downloads",
    {},
    pageHeader("Downloads"),
    storageLine,
    notes,
    content,
    footNotes
  );
  let shape = null;
  let cards = new Map();

  async function drawStorage() {
    const info = await storageInfo();
    const parts = [];
    if (info.used) parts.push(`Using ${formatBytes(info.used)}`);
    if (info.quota) parts.push(`${formatBytes(info.free)} free for Nuvio`);
    storageLine.textContent = parts.join(" · ");
    const items = downloads();
    const running = items.some(isRunning);
    const device = deviceWord();
    const apple = device === "iPad" || device === "iPhone";
    const system = device === "iPad" ? "iPadOS" : device === "iPhone" ? "iOS" : "the browser";
    fill(
      notes,
      unplayableNote(),
      !downloadsSupported()
        ? h("p.downloads-note", {}, `Can't download on this device: ${downloadsProblem()}.`)
        : null,
      // Safari and Home Screen apps keep separate storage. Android browsers
      // share theirs with the installed app, so the note is for Apple only.
      downloadsSupported() && !isStandalone() && apple
        ? h(
            "p.downloads-note",
            {},
            "Download from the Nuvio app on your Home Screen. Safari and the Home Screen app keep separate storage, so downloads made here won't show there."
          )
        : null
    );
    fill(
      footNotes,
      running
        ? h(
            "p.downloads-note",
            {},
            `Downloads keep going while you use the rest of Nuvio. If you switch to another app or lock the ${device}, they pause and carry on from where they stopped when you come back.`
          )
        : null,
      items.length && !info.persisted
        ? h(
            "p.downloads-note.is-quiet",
            {},
            `If your ${device} gets very low on space, ${system} may clear downloads. Check they're here before you go offline.`
          )
        : null
    );
  }

  function draw() {
    const groups = groupDownloads(downloads());
    const nextShape = groups.map((g) => `${g.key}:${g.items.length}`).join("|");
    if (nextShape === shape) {
      for (const group of groups) cards.get(group.key)?.update(group);
      return;
    }
    shape = nextShape;
    cards = new Map();
    fill(
      content,
      groups.length
        ? h(
            "div.poster-grid.downloads-grid",
            {},
            groups.map((group) => {
              const card = downloadCard(group);
              cards.set(group.key, card);
              return card.el;
            })
          )
        : emptyState(
            "No downloads yet",
            "Pick a film or episode, then tap the download button next to a source. Downloads play here without internet.",
            "download"
          )
    );
  }
  return { el, draw, drawStorage };
}

export function renderDownloads(params = []) {
  const key = params[0] ? String(params[0]) : "";
  const page = key ? groupPage(key) : listPage();
  let frame = 0;

  // Progress arrives a few times a second: redraw at most once per frame.
  const onChange = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      page.draw();
    });
  };
  let storageTimer = null;
  const onAnyChange = () => {
    onChange();
    if (!page.drawStorage) return;
    clearTimeout(storageTimer);
    storageTimer = setTimeout(page.drawStorage, 1500);
  };
  window.addEventListener("nuvio:downloads", onAnyChange);

  return {
    el: page.el,
    onShow() {
      page.draw();
      page.drawStorage?.();
      // Older downloads: find any that won't play here (redraws if so).
      checkSavedFormats();
    },
    destroy() {
      window.removeEventListener("nuvio:downloads", onAnyChange);
      cancelAnimationFrame(frame);
      clearTimeout(storageTimer);
    }
  };
}
