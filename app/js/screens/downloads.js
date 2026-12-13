// Downloads: films and episodes saved on this device, to watch with no
// internet. Works offline (the app itself is kept by the service worker).
import { h, icon, img, fill } from "../dom.js";
import { pageHeader, emptyState } from "../components.js";
import { openSheet, toast } from "../sheet.js";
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
  refreshDownloadSubtitles
} from "../downloads.js";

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
  return entry.season != null && entry.season !== ""
    ? `${entry.name} · S${entry.season} E${entry.episode}`
    : entry.name || "Video";
}

function row(entry) {
  const isEpisode = entry.season != null && entry.season !== "";
  const art = entry.thumbnail && isEpisode ? entry.thumbnail : entry.poster;
  const done = entry.status === "done";
  const running = entry.status === "downloading" || entry.status === "queued";
  const actionButton = (name, labelText, onClick, cls = "") =>
    h(
      `button.download-action${cls}`,
      { type: "button", "aria-label": labelText, onclick: onClick },
      icon(name, 22)
    );
  const play = () => startPlayback(offlinePlayback(entry));
  return h(
    "div.download-row",
    { class: `is-${entry.status}` },
    h(
      "button.download-art",
      {
        type: "button",
        class: isEpisode && entry.thumbnail ? "is-wide" : "",
        "aria-label": done ? `Play ${titleOf(entry)}` : titleOf(entry),
        onclick: done ? play : null
      },
      art ? img(art, "download-art-img", "") : icon("movie", 28),
      done ? h("span.download-art-play", {}, icon("play", 22)) : null
    ),
    h(
      "div.download-copy",
      {},
      h("div.download-title", {}, entry.name || "Video"),
      isEpisode
        ? h(
            "div.download-sub",
            {},
            `S${entry.season} E${entry.episode}${entry.episodeTitle ? ` · ${entry.episodeTitle}` : ""}`
          )
        : entry.year
          ? h("div.download-sub", {}, String(entry.year))
          : null,
      h("div.download-status", {}, statusText(entry)),
      subtitleLine(entry)
        ? h("div.download-status.is-subs", {}, icon("cc", 14), subtitleLine(entry))
        : null,
      done
        ? null
        : h(
            "div.download-bar",
            {},
            h("div.download-bar-fill", { style: { width: `${progressRatio(entry) * 100}%` } })
          )
    ),
    h(
      "div.download-actions",
      {},
      done ? actionButton("play", "Play", play, ".is-primary") : null,
      done ? actionButton("cc", "Subtitles", () => openSubtitlesSheet(entry)) : null,
      running ? actionButton("pause", "Pause", () => pauseDownload(entry.id)) : null,
      entry.status === "paused" || entry.status === "failed"
        ? actionButton("refresh", "Resume", () => resumeDownload(entry.id))
        : null,
      actionButton("trash", "Delete", () => confirmDelete(entry))
    )
  );
}

export function renderDownloads() {
  const storageLine = h("p.downloads-storage");
  const notes = h("div.downloads-notes");
  const content = h("div.downloads-list");
  const root = h(
    "div.screen.screen-downloads",
    {},
    pageHeader("Downloads"),
    storageLine,
    notes,
    content
  );
  let frame = 0;

  async function drawStorage() {
    const info = await storageInfo();
    const parts = [];
    if (info.used) parts.push(`Using ${formatBytes(info.used)}`);
    if (info.quota) parts.push(`${formatBytes(info.free)} free for Nuvio`);
    storageLine.textContent = parts.join(" · ");
    const items = downloads();
    const running = items.some((e) => e.status === "downloading" || e.status === "queued");
    fill(
      notes,
      !downloadsSupported()
        ? h("p.downloads-note", {}, `Can't download on this device: ${downloadsProblem()}.`)
        : null,
      downloadsSupported() && !isStandalone()
        ? h(
            "p.downloads-note",
            {},
            "Download from the Nuvio app on your Home Screen. Safari and the Home Screen app keep separate storage, so downloads made here won't show there."
          )
        : null,
      running
        ? h(
            "p.downloads-note",
            {},
            "Downloads keep going while you use the rest of Nuvio. If you switch to another app or lock the iPad, they pause and carry on from where they stopped when you come back."
          )
        : null,
      items.length && !info.persisted
        ? h(
            "p.downloads-note.is-quiet",
            {},
            "If your iPad gets very low on space, iPadOS may clear downloads. Check they're here before you go offline."
          )
        : null
    );
  }

  function draw() {
    const items = downloads();
    fill(
      content,
      items.length
        ? items.map(row)
        : emptyState(
            "No downloads yet",
            "Pick a film or episode, then tap the download button next to a source. Downloads play here without internet.",
            "download"
          )
    );
  }

  // Progress arrives a few times a second: redraw at most once per frame.
  const onChange = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  };
  let storageTimer = null;
  const onAnyChange = () => {
    onChange();
    clearTimeout(storageTimer);
    storageTimer = setTimeout(drawStorage, 1500);
  };
  window.addEventListener("nuvio:downloads", onAnyChange);

  return {
    el: root,
    onShow() {
      draw();
      drawStorage();
    },
    destroy() {
      window.removeEventListener("nuvio:downloads", onAnyChange);
      cancelAnimationFrame(frame);
      clearTimeout(storageTimer);
    }
  };
}
