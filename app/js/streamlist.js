// Stream results from every stream add-on, with per-add-on filter chips.
// Used by the stream picker page and the player's Sources panel.
import { h, icon, safeHttpUrl, fill } from "./dom.js";
import { fetchStreams } from "./addons.js";
import { pref } from "./prefs.js";
import { navigate } from "./router.js";
import { toast } from "./sheet.js";
import { isTvMode } from "./tvCore.js";
import { tvOrder } from "./playbackCore.js";
import { emptyStreamsMessage, rankSources, targetResolution } from "./sourceRank.js";
import { codecHint, deviceUnplayableCodecs } from "./downloadsCore.js";

// Sources (items with a .stream) in the order this device should show and
// try them: its resolution first (1080p on the iPad, 4K on the TV, unless
// changed in Settings), smaller well-seeded files first within it, and on
// the TV, Dolby Vision and AV1 last; elsewhere, formats this device can't
// play (AV1 on most iPads) last. Returns a new list.
export function orderSources(list) {
  const tv = isTvMode();
  const ranked = rankSources(list, {
    target: targetResolution(pref("device.streamRes", "auto"), tv),
    preferSmall: pref("device.preferSmall", true)
  });
  if (tv) return tvOrder(ranked);
  const blocked = deviceUnplayableCodecs();
  if (!blocked.length) return [...ranked];
  const wontPlay = (item) => blocked.includes(codecHint(item.stream));
  return [...ranked.filter((item) => !wontPlay(item)), ...ranked.filter(wontPlay)];
}

export function streamLines(stream) {
  const text = [stream.title, stream.description].filter(Boolean).join("\n");
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

const SIZE_RE = /(\d+(?:[.,]\d+)?)\s?(TB|GB|MB)\b/i;

// File size as text, from behaviorHints.videoSize or the stream's description.
export function streamSize(stream) {
  const bytes = Number(stream?.behaviorHints?.videoSize);
  if (bytes > 0) {
    const gb = bytes / 1024 ** 3;
    return gb >= 1 ? `${gb.toFixed(gb >= 10 ? 0 : 1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
  }
  const match = streamLines(stream).join(" ").match(SIZE_RE);
  return match ? `${match[1].replace(",", ".")} ${match[2].toUpperCase()}` : "";
}

// Can Safari play this stream itself? MKV/AVI need VLC or Infuse.
// Returns "native", "external" or "unknown" (no file name to go on).
const EXTERNAL_RE = /\.(mkv|avi|wmv|flv|divx|ts)(?:$|[?#\s"'])/i;
const NATIVE_RE = /\.(mp4|m4v|mov|webm|m3u8)(?:$|[?#\s"'])/i;
export function playability(stream) {
  const hints = stream?.behaviorHints || {};
  let path = "";
  try {
    path = decodeURIComponent(new URL(stream.url).pathname);
  } catch (_) {
    path = "";
  }
  const names = [hints.filename, path, ...streamLines(stream)].filter(Boolean).join(" \n ");
  if (/m3u8|\/hls\//i.test(path)) return "native";
  if (EXTERNAL_RE.test(names) || /\bmkv\b/i.test(names)) return "external";
  if (NATIVE_RE.test(names) || /\b(mp4|webm)\b/i.test(names)) return "native";
  return "unknown";
}

// Some add-ons list a utility "stream" that is really a button, such as
// Comet's "Sync debrid account library now." Opening it plays a status clip,
// so it's never auto-played and tapping it just runs the action.
const ACTION_RE =
  /\b(sync|refresh|rescan|update)\b[^\n]{0,40}\b(debrid|account|library|cache)\b|\bclear (the )?cache\b/i;
export function isActionStream(stream) {
  const text = [stream?.name, stream?.title, stream?.description].filter(Boolean).join("\n");
  return ACTION_RE.test(text) && !/\b(\d{3,4}p|4k|2160p|x26[45]|hevc|web-?dl|bluray)\b/i.test(text);
}

// "MKV files": try them in the app first (Safari plays many MKVs, depending on
// the formats inside), or always send them to a player app.
export function mkvToPlayerApp() {
  return pref("streams.mkvMode", "app") === "external";
}

// Picks the stream to auto-play from the add-on groups, or null.
// mode: "first" | "regex"; bingeGroup: prefer the same source as last episode.
// Sources go in this device's order first (orderSources).
export function autoPick(groups, { mode, pattern = "", bingeGroup = "" }) {
  let playable = groups.flatMap((group) =>
    group.streams
      .filter(
        (stream) =>
          safeHttpUrl(stream.url) &&
          !isActionStream(stream) &&
          (!mkvToPlayerApp() || playability(stream) !== "external")
      )
      .map((stream) => ({ stream, addon: group.addon }))
  );
  if (!playable.length) return null;
  playable = orderSources(playable);
  if (bingeGroup) {
    const same = playable.find((p) => p.stream.behaviorHints?.bingeGroup === bingeGroup);
    if (same) return same;
  }
  if (mode === "first") return playable[0];
  if (mode === "regex" && pattern) {
    let re;
    try {
      re = new RegExp(pattern, "i");
    } catch (_) {
      return null;
    }
    return (
      playable.find((p) => re.test([p.stream.name, ...streamLines(p.stream)].join(" "))) || null
    );
  }
  return null;
}

export function choiceFor({ stream, addon }) {
  const lines = streamLines(stream);
  return {
    url: safeHttpUrl(stream.url),
    streamTitle: lines[0] || (stream.name || addon.manifest.name).trim(),
    addonName: addon.manifest.name,
    bingeGroup: stream.behaviorHints?.bingeGroup || "",
    stream
  };
}

// onPlay({ url, streamTitle, addonName, bingeGroup, stream });
// onExternal(url, tryHere) where tryHere() plays it in the app anyway.
// onUpdate(groups, done) runs after each add-on answers.
// onCast(choice), when given, adds a "Play on TV" button to each playable row.
export function createStreamList(
  context,
  { onPlay, onExternal, onUpdate, onDownload, onCast, currentUrl = "" }
) {
  const chips = h("div.stream-chips");
  const list = h("div.stream-list");
  const status = h("div.stream-status");
  const el = h("div.stream-panel-body", {}, chips, status, list);
  let groups = [];
  let filter = "all";
  let generation = 0;

  function renderChips() {
    const refresh = h(
      "button.chip-round",
      { type: "button", "aria-label": "Refresh", onclick: () => load({ refresh: true }) },
      icon("refresh", 20)
    );
    const chip = (value, label, disabled = false) =>
      h(
        "button.stream-chip",
        {
          type: "button",
          class: `${filter === value ? "is-selected" : ""} ${disabled ? "is-empty" : ""}`,
          onclick: () => {
            filter = value;
            renderChips();
            renderList();
          }
        },
        label
      );
    fill(
      chips,
      refresh,
      chip("all", "All"),
      ...groups.map((group) =>
        chip(group.addon.url, group.addon.manifest.name, !group.streams.length)
      )
    );
  }

  function row(stream, addon) {
    const playUrl = safeHttpUrl(stream.url);
    const externalUrl = safeHttpUrl(stream.externalUrl);
    const lines = streamLines(stream);
    const name = (stream.name || addon.manifest.name).trim();
    const isCurrent = playUrl && playUrl === currentUrl;
    const size = pref("streams.sizeBadges", true) ? streamSize(stream) : "";
    const isAction = !!playUrl && isActionStream(stream);
    const isMkv = playUrl && !isAction && playability(stream) === "external";
    const needsPlayer = isMkv && mkvToPlayerApp();
    return h(
      "div.stream-card",
      {
        class: `${playUrl ? "" : "is-disabled"} ${isCurrent ? "is-current" : ""} ${needsPlayer ? "needs-player" : ""} ${isAction ? "is-action" : ""} badge-${pref("streams.badgePos", "bottom")}`
      },
      h(
        "button.stream-main",
        {
          type: "button",
          onclick: () => {
            if (isAction) {
              // Ask the add-on to run it in the background; nothing to watch.
              fetch(playUrl, { mode: "no-cors", credentials: "omit" }).catch(() => {});
              toast(`Asked ${addon.manifest.name} to do it. Give it a minute, then refresh.`);
            } else if (needsPlayer) {
              onExternal(playUrl, () => onPlay(choiceFor({ stream, addon })), true);
            } else if (playUrl) {
              onPlay(choiceFor({ stream, addon }));
            } else if (externalUrl) {
              window.open(externalUrl, "_blank", "noopener");
            } else if (stream.ytId) {
              window.open(
                `https://www.youtube.com/watch?v=${encodeURIComponent(stream.ytId)}`,
                "_blank",
                "noopener"
              );
            } else {
              toast(
                stream.infoHash
                  ? "Torrent streams can't play in a browser. Use a debrid add-on."
                  : "This stream has no playable link."
              );
            }
          }
        },
        pref("streams.addonLogo", false) && safeHttpUrl(addon.manifest.logo)
          ? h(
              "span.stream-addon",
              {},
              h("img.stream-addon-logo", {
                src: safeHttpUrl(addon.manifest.logo),
                alt: "",
                loading: "lazy"
              }),
              addon.manifest.name
            )
          : null,
        name.split("\n").map((part) => h("span.stream-name", {}, part)),
        lines.map((line) => h("span.stream-line", {}, line)),
        h(
          "span.stream-badges",
          {},
          isAction ? h("span.stream-size", {}, "Action, not a video") : null,
          size && !isAction ? h("span.stream-size", {}, size) : null,
          needsPlayer
            ? h("span.stream-size.is-player", {}, "Opens in VLC / Infuse")
            : isMkv
              ? h("span.stream-size", {}, "MKV")
              : null
        )
      ),
      playUrl && !isAction && onCast
        ? h(
            "button.stream-more.stream-cast",
            {
              type: "button",
              "aria-label": "Play on TV",
              onclick: () => onCast(choiceFor({ stream, addon }))
            },
            icon("tv", 20)
          )
        : null,
      // No download button on a format this device can't play: it wouldn't
      // play offline.
      playUrl &&
        !isAction &&
        onDownload &&
        !/m3u8|\/hls\//i.test(playUrl) &&
        !deviceUnplayableCodecs().includes(codecHint(stream))
        ? h(
            "button.stream-more.stream-download",
            {
              type: "button",
              "aria-label": "Download to watch offline",
              onclick: () => onDownload(choiceFor({ stream, addon }))
            },
            icon("download", 20)
          )
        : null,
      playUrl && !isAction
        ? h(
            "button.stream-more",
            {
              type: "button",
              "aria-label": "Other players",
              onclick: () =>
                onExternal(playUrl, () => onPlay(choiceFor({ stream, addon })), needsPlayer)
            },
            icon("external", 20)
          )
        : null
    );
  }

  function renderList() {
    const visible = groups.filter((group) => filter === "all" || group.addon.url === filter);
    // With "MKV files: Open in player app", MKVs go last.
    const rank = (s) => (mkvToPlayerApp() && playability(s) === "external" ? 1 : 0);
    const byMkv = (items) =>
      items
        .map((item, i) => ({ item, i }))
        .sort((a, b) => rank(a.item.stream) - rank(b.item.stream) || a.i - b.i)
        .map(({ item }) => row(item.stream, item.addon));
    // "Add-on order": each add-on's own list, as it sent it.
    if (!targetResolution(pref("device.streamRes", "auto"), isTvMode())) {
      fill(
        list,
        ...visible.flatMap((group) =>
          byMkv(group.streams.map((stream) => ({ stream, addon: group.addon })))
        )
      );
      return;
    }
    // Otherwise every add-on's sources in one list, best for this device first.
    const items = visible.flatMap((group) =>
      group.streams.map((stream) => ({ stream, addon: group.addon }))
    );
    fill(list, ...byMkv(orderSources(items)));
  }

  // Refresh asks every add-on again; otherwise answers from the last few
  // minutes are reused (see fetchStreams).
  async function load({ refresh = false } = {}) {
    const gen = ++generation;
    groups = [];
    fill(list);
    fill(status, h("span.spinner"), "Finding streams…");
    renderChips();
    const count = await fetchStreams(
      context.type,
      context.videoId,
      (result) => {
        if (gen !== generation) return;
        groups.push(result);
        renderChips();
        renderList();
        if (result.streams.length) fill(status);
        onUpdate?.(groups, false);
      },
      { refresh }
    );
    if (gen !== generation) return;
    onUpdate?.(groups, true);
    if (!groups.some((group) => group.streams.length)) {
      fill(
        status,
        count
          ? emptyStreamsMessage(groups)
          : h(
              "span",
              {},
              "No streaming add-ons installed. ",
              h(
                "button.link-button",
                { type: "button", onclick: () => navigate("addons") },
                "Add one"
              )
            )
      );
    }
  }

  load();
  return { el, reload: load, setStatus: (...nodes) => fill(status, ...nodes) };
}
