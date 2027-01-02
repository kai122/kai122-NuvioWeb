// Live: free sports channels, streamed by the channels' own owners, grouped
// into sports collections (Football, Motorsport and so on), with what's on
// now. Below them, your own playlists (an M3U link and an optional TV guide),
// and free sports apps that can't play inside Nuvio.
//
// Which channels play depends on where you are: most free channels are made
// for one country. The deploy checks every link from the US
// (scripts/touch/live-check.mjs, live/status.json) and builds the guide
// (live/guide.json); this screen checks the links again from this device and
// plays the first one that answers, with the others as backups.
import { h, icon, img, fill, safeHttpUrl } from "../dom.js";
import { navigate, back } from "../router.js";
import { store } from "../store.js";
import { pageHeader, emptyState } from "../components.js";
import { openSheet, toast } from "../sheet.js";
import { startPlayback } from "./streams.js";
import {
  groupByCollection,
  groupByTitle,
  parseM3u,
  parseXmltv,
  nowNext,
  qualityLabel,
  orderUrls,
  hostOf,
  nameKey
} from "../liveCore.js";

const PLAYLISTS_KEY = "nuvioTouch.livePlaylists";

// Saves this profile's playlists and tells the sync (companionSync.js), so
// the other devices signed in to the Nuvio account get them too.
function savePlaylists(lists) {
  store.saveScoped(PLAYLISTS_KEY, lists);
  store.saveForProfile(store.activeProfileId, "livePlaylistsAt", Date.now());
  store.announceLocal("live");
}
const CHECK_KEY = "nuvioTouch.liveChecks";
const CHECK_TTL = 20 * 60 * 1000;
const CHECK_TIMEOUT = 7000;

// Free sports that play only in their own app or site.
const APPS = [
  {
    name: "FIFA+ on DAZN",
    text: "Free live matches from about 100 football associations, plus World Cup replays. Free sign-up; what's live depends on the country.",
    url: "https://www.dazn.com/"
  },
  {
    name: "Olympics.com",
    text: "Free Olympic sport, live events in some countries, and replays.",
    url: "https://www.olympics.com/en/video/"
  },
  {
    name: "RugbyPass TV",
    text: "World Rugby's free service: live and past internationals in many countries. Free sign-up.",
    url: "https://www.rugbypass.tv/"
  },
  {
    name: "Red Bull TV",
    text: "Red Bull's live events and films, free worldwide.",
    url: "https://www.redbull.com/int-en/discover"
  },
  {
    name: "SABC+",
    text: "South Africa's public broadcaster, with SABC Sport when it has the rights. Free sign-up, works only in South Africa.",
    url: "https://www.sabc-plus.com/"
  }
];

// What was loaded last, so coming back from the player draws at once (and
// keeps your place) while a fresh copy loads.
const cache = { channels: null, status: null, guide: null, logos: null, playlists: new Map() };

async function getJson(path) {
  try {
    const res = await fetch(new URL(path, document.baseURI), { cache: "no-cache" });
    return res.ok ? await res.json() : null;
  } catch (_) {
    return null;
  }
}

function readChecks() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(CHECK_KEY) || "{}");
    const now = Date.now();
    return Object.fromEntries(Object.entries(saved).filter(([, v]) => now - v.at < CHECK_TTL));
  } catch (_) {
    return {};
  }
}

function saveChecks(checks) {
  try {
    sessionStorage.setItem(CHECK_KEY, JSON.stringify(checks));
  } catch (_) {
    /* ignore */
  }
}

// Does this device get the playlist? "ok", "blocked" (the site said no, as
// it does outside the country a channel is made for) or "unknown" (the site
// doesn't let apps read it, or no answer in time; it may still play).
async function checkLink(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT);
  try {
    const res = await fetch(url, { cache: "no-store", signal: controller.signal });
    if (!res.ok) return "blocked";
    const text = await res.text();
    return text.includes("#EXTM3U") ? "ok" : "blocked";
  } catch (_) {
    return "unknown";
  } finally {
    clearTimeout(timer);
  }
}

function playChannel(channel, checks, nowTitle = "") {
  const failed = new Set(channel.urls.filter((u) => checks[u]?.state === "blocked"));
  const ok = channel.urls.filter((u) => checks[u]?.state === "ok");
  const urls = [...new Set([...ok, ...orderUrls(channel.urls, failed)])];
  startPlayback({
    url: urls[0],
    backups: urls.slice(1),
    live: true,
    name: channel.name,
    subtitle: nowTitle || "Live",
    logo: channel.logo || "",
    poster: channel.logo || "",
    channelId: channel.id || ""
  });
}

// The list's logo first (a plain logo), then the guide's (often a poster),
// and the name when neither loads.
function logoTile(channel, guideLogo) {
  const urls = [channel.logo, guideLogo].filter(Boolean);
  const image = urls.length ? img(urls[0], "live-logo-img", "") : null;
  if (image && urls[1])
    image.addEventListener(
      "error",
      () => {
        image.classList.remove("is-broken");
        image.src = urls[1];
      },
      { once: true }
    );
  return h("div.live-logo", {}, image, h("span.live-logo-name", {}, channel.name));
}

export function renderLive(params = []) {
  if (params[0] === "playlist") return renderPlaylist(Number(params[1]));
  const addButton = h(
    "button.pill-button.is-ghost",
    { type: "button", onclick: () => openPlaylistSheet() },
    icon("add", 18),
    h("span", {}, "Playlist")
  );
  const body = h("div.live-body");
  const root = h("div.screen.screen-live", {}, pageHeader("Live", addButton), body);

  let channels = [];
  let status = null;
  let guide = {};
  let logos = {};
  let checks = readChecks();
  let alive = true;
  const cards = new Map(); // channel id -> card elements to update

  function stateOf(channel) {
    const states = channel.urls.map((u) => checks[u]?.state);
    if (states.includes("ok")) return "ok";
    if (states.length && states.every((s) => s === "blocked")) return "blocked";
    if (status?.channels?.[channel.id] && !status.channels[channel.id].ok) return "down";
    return "unknown";
  }

  function onNow(channel) {
    const { now, next } = nowNext(guide[channel.id] || [], Date.now());
    return { now, next };
  }

  function badgeText(channel) {
    const st = status?.channels?.[channel.id];
    return qualityLabel({ height: st?.height || 0, fps: st?.fps || 0 });
  }

  function card(channel) {
    const state = stateOf(channel);
    const { now } = onNow(channel);
    const quality = badgeText(channel);
    const line = h("div.live-now", {}, now ? now.title : channel.feed);
    const chip = h("span.live-chip");
    const el = h(
      "button.live-card",
      {
        type: "button",
        class: `is-${state}`,
        "aria-label": `${channel.name}${now ? `, now: ${now.title}` : ""}`,
        onclick: () => playChannel(channel, checks, onNow(channel).now?.title || ""),
        oncontextmenu: (event) => {
          event.preventDefault();
          openChannelSheet(channel);
        }
      },
      h(
        "div.live-frame",
        {},
        logoTile(channel, logos[channel.id]),
        quality ? h("span.live-quality", {}, quality) : null,
        chip
      ),
      h("div.live-name", {}, channel.name),
      line
    );
    const info = h(
      "button.live-info",
      {
        type: "button",
        "aria-label": `About ${channel.name}`,
        onclick: () => openChannelSheet(channel)
      },
      icon("info", 18)
    );
    const wrap = h("div.live-card-wrap", {}, el, info);
    const list = cards.get(channel.id) || [];
    list.push({ el, chip, line });
    cards.set(channel.id, list);
    paintChip(channel, chip, el);
    return wrap;
  }

  function paintChip(channel, chip, el) {
    const state = stateOf(channel);
    el.classList.remove("is-ok", "is-blocked", "is-down", "is-unknown");
    el.classList.add(`is-${state}`);
    chip.textContent =
      state === "blocked"
        ? "Not here"
        : state === "down"
          ? "Off air"
          : state === "ok"
            ? "Live"
            : "";
    chip.hidden = !chip.textContent;
  }

  function openChannelSheet(channel) {
    const st = status?.channels?.[channel.id];
    const { now, next } = onNow(channel);
    const time = (ms) =>
      new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    const sheet = openSheet({
      title: channel.name,
      content: h(
        "div.live-sheet",
        {},
        now
          ? h(
              "div.live-sheet-now",
              {},
              h("div.live-sheet-label", {}, `Now, until ${time(now.stop)}`),
              h("div.live-sheet-title", {}, now.title),
              now.desc ? h("div.live-sheet-desc", {}, now.desc) : null
            )
          : null,
        next
          ? h(
              "div.live-sheet-now",
              {},
              h("div.live-sheet-label", {}, `Next, ${time(next.start)}`),
              h("div.live-sheet-title", {}, next.title)
            )
          : null,
        h(
          "div.form-hint",
          {},
          `${channel.owner ? `From ${channel.owner}. ` : ""}${channel.feed || ""}.`,
          st
            ? ` Checked ${new Date(status.checkedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} from the US: ${st.ok ? "it played" : "it didn't play"}.`
            : ""
        ),
        h("div.live-sheet-label", {}, "Links"),
        h(
          "div.option-list",
          {},
          channel.urls.map((url, i) => {
            const state = checks[url]?.state;
            const label =
              state === "ok"
                ? "Works here"
                : state === "blocked"
                  ? "Blocked here"
                  : "Not checked here";
            return h(
              "button.option",
              {
                type: "button",
                onclick: () => {
                  sheet.close();
                  startPlayback({
                    url,
                    backups: channel.urls.filter((u) => u !== url),
                    live: true,
                    name: channel.name,
                    subtitle: now?.title || "Live",
                    logo: channel.logo || "",
                    poster: channel.logo || "",
                    channelId: channel.id
                  });
                }
              },
              h(
                "span",
                {},
                `${i === 0 ? "Main" : `Backup ${i}`} · ${hostOf(url)}`,
                h("span.option-sub", {}, label)
              ),
              icon("play", 18)
            );
          }),
          channel.website
            ? h(
                "a.option",
                { href: channel.website, target: "_blank", rel: "noopener noreferrer" },
                h("span", {}, "Channel's website"),
                icon("external", 18)
              )
            : null
        )
      )
    });
  }

  async function runChecks() {
    const todo = [];
    for (const ch of channels) {
      for (const url of ch.urls) {
        if (!checks[url]) todo.push({ ch, url });
        if (checks[url]?.state === "ok") break; // one working link is enough
      }
    }
    let i = 0;
    const worker = async () => {
      while (alive && i < todo.length) {
        const { ch, url } = todo[i++];
        if (ch.urls.some((u) => checks[u]?.state === "ok")) continue;
        checks[url] = { state: await checkLink(url), at: Date.now() };
        saveChecks(checks);
        for (const c of cards.get(ch.id) || []) paintChip(ch, c.chip, c.el);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (alive) drawSummary();
  }

  const summary = h("div.live-summary");
  function drawSummary() {
    const here = channels.filter((c) => stateOf(c) === "ok").length;
    const blocked = channels.filter((c) => stateOf(c) === "blocked").length;
    const parts = [`${channels.length} free channels from their owners.`];
    if (here) parts.push(`${here} answered on this device.`);
    if (blocked)
      parts.push(
        blocked === 1
          ? "1 is made for other countries and won't play here."
          : `${blocked} are made for other countries and won't play here.`
      );
    summary.textContent = parts.join(" ");
  }

  function playlistsSection() {
    const lists = store.scoped(PLAYLISTS_KEY, []);
    return h(
      "section.live-section",
      {},
      h("h2.row-title", {}, "My playlists"),
      lists.length
        ? h(
            "div.option-list",
            {},
            lists.map((p, i) =>
              h(
                "button.option",
                { type: "button", onclick: () => navigate(`live/playlist/${i}`) },
                h("span", {}, p.name, h("span.option-sub", {}, hostOf(p.url))),
                icon("chevronRight", 18)
              )
            )
          )
        : h(
            "div.form-hint",
            {},
            "Add an M3U playlist link, and a TV guide (XMLTV) link if you have one. They're kept for this profile, and your other devices signed in to Nuvio get them too."
          )
    );
  }

  function appsSection() {
    return h(
      "section.live-section",
      {},
      h("h2.row-title", {}, "Free sports apps"),
      h("div.form-hint", {}, "These are free and legal but only play in their own app or site."),
      h(
        "div.option-list",
        {},
        APPS.map((a) =>
          h(
            "a.option.live-app",
            { href: a.url, target: "_blank", rel: "noopener noreferrer" },
            h("span", {}, a.name, h("span.option-sub", {}, a.text)),
            icon("external", 18)
          )
        )
      )
    );
  }

  function draw() {
    cards.clear();
    if (!channels.length) {
      fill(
        body,
        emptyState("Live channels didn't load", "Check the internet and open Live again.", "tv"),
        playlistsSection(),
        appsSection()
      );
      return;
    }
    const rows = groupByCollection(channels).map((col) =>
      h(
        "section.row.live-row",
        {},
        h("div.row-head", {}, h("h2.row-title", {}, col.label)),
        h("div.row-track", {}, col.channels.map(card))
      )
    );
    drawSummary();
    fill(body, summary, ...rows, playlistsSection(), appsSection());
  }

  function openPlaylistSheet() {
    const name = h("input.text-field", { type: "text", placeholder: "Name", maxlength: "40" });
    const url = h("input.text-field", {
      type: "url",
      placeholder: "Playlist link (https://…m3u)",
      autocapitalize: "off",
      autocorrect: "off",
      spellcheck: "false"
    });
    const epg = h("input.text-field", {
      type: "url",
      placeholder: "TV guide link (optional, XMLTV)",
      autocapitalize: "off",
      autocorrect: "off",
      spellcheck: "false"
    });
    const error = h("div.form-error");
    const submit = h("button.play-button.is-wide", { type: "button" }, h("span", {}, "Add"));
    const sheet = openSheet({
      title: "Add a playlist",
      content: h(
        "div.form",
        {},
        h(
          "div.form-hint",
          {},
          "Only add playlists you're allowed to watch. Nuvio keeps the links for this profile on this device."
        ),
        name,
        url,
        epg,
        error,
        submit
      )
    });
    submit.addEventListener("click", () => {
      const link = safeHttpUrl(url.value.trim());
      const guideLink = epg.value.trim() ? safeHttpUrl(epg.value.trim()) : "";
      if (!link) {
        error.textContent = "Enter the playlist's web link (https://…).";
        return;
      }
      if (epg.value.trim() && !guideLink) {
        error.textContent = "The TV guide link isn't a web link.";
        return;
      }
      const lists = store.scoped(PLAYLISTS_KEY, []);
      lists.push({
        name: name.value.trim() || hostOf(link) || "Playlist",
        url: link,
        guide: guideLink
      });
      savePlaylists(lists);
      sheet.close();
      toast("Playlist added");
      draw();
    });
  }

  async function load() {
    const [list, st, gd] = await Promise.all([
      getJson("live/channels.json"),
      getJson("live/status.json"),
      getJson("live/guide.json")
    ]);
    if (!alive) return;
    const fresh = (list?.channels || []).filter((c) => c?.urls?.length);
    if (!fresh.length && cache.channels) return; // offline: keep what's shown
    const same =
      cache.channels &&
      JSON.stringify(fresh) === JSON.stringify(cache.channels) &&
      JSON.stringify(st) === JSON.stringify(cache.status) &&
      JSON.stringify(gd?.channels || {}) === JSON.stringify(cache.guide) &&
      JSON.stringify(gd?.logos || {}) === JSON.stringify(cache.logos);
    cache.channels = channels = fresh;
    cache.status = status = st;
    cache.guide = guide = gd?.channels || {};
    cache.logos = logos = gd?.logos || {};
    if (same) return;
    draw();
    runChecks();
  }

  if (cache.channels) {
    channels = cache.channels;
    status = cache.status;
    guide = cache.guide || {};
    logos = cache.logos || {};
    draw();
    runChecks();
  } else body.append(h("div.live-loading", {}, h("span.spinner")));
  load();
  const timer = setInterval(() => {
    // What's on now moves on: refresh the lines once a minute.
    for (const ch of channels)
      for (const c of cards.get(ch.id) || []) {
        const { now } = onNow(ch);
        c.line.textContent = now ? now.title : ch.feed;
      }
  }, 60000);

  return {
    el: root,
    onShow() {
      checks = { ...readChecks(), ...checks };
    },
    destroy() {
      alive = false;
      clearInterval(timer);
    }
  };
}

// --- One of your playlists ------------------------------------------------------

async function readText(url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (/\.gz($|\?)/i.test(url) && typeof DecompressionStream === "function") {
    const stream = res.body.pipeThrough(new DecompressionStream("gzip"));
    return await new Response(stream).text();
  }
  return await res.text();
}

function renderPlaylist(index) {
  const lists = store.scoped(PLAYLISTS_KEY, []);
  const item = lists[index];
  const removeButton = h(
    "button.pill-button.is-ghost",
    {
      type: "button",
      onclick: () => {
        const all = store.scoped(PLAYLISTS_KEY, []);
        all.splice(index, 1);
        savePlaylists(all);
        toast("Playlist removed");
        back("live");
      }
    },
    "Remove"
  );
  const body = h("div.live-body");
  const search = h("input.text-field.live-search", {
    type: "search",
    placeholder: "Search channels"
  });
  const root = h(
    "div.screen.screen-live",
    {},
    pageHeader(item?.name || "Playlist", item ? removeButton : null),
    item ? search : null,
    body
  );
  if (!item) {
    body.append(emptyState("Playlist not found", "It may have been removed.", "tv"));
    return { el: root };
  }

  let channels = [];
  let guide = {};
  let alive = true;

  function draw() {
    const q = search.value.trim().toLowerCase();
    const shown = q ? channels.filter((c) => c.name.toLowerCase().includes(q)) : channels;
    const groups = groupByTitle(shown.slice(0, 1500));
    fill(
      body,
      h("div.live-summary", {}, `${channels.length} channels`),
      ...groups.map((g) =>
        h(
          "section.live-section",
          {},
          h("h2.row-title", {}, g.label),
          h(
            "div.option-list",
            {},
            g.channels.map((ch) => {
              const list = (ch.tvgId && guide[ch.tvgId]) || guide[nameKey(ch.name)] || [];
              const { now } = nowNext(list, Date.now());
              return h(
                "button.option.live-list-item",
                {
                  type: "button",
                  onclick: () =>
                    startPlayback({
                      url: ch.url,
                      live: true,
                      name: ch.name,
                      subtitle: now?.title || g.label,
                      logo: ch.logo,
                      poster: ch.logo
                    })
                },
                h(
                  "span.live-list-main",
                  {},
                  ch.logo ? img(ch.logo, "live-list-logo", "") : h("span.live-list-logo"),
                  h("span", {}, ch.name, now ? h("span.option-sub", {}, now.title) : null)
                ),
                icon("play", 18)
              );
            })
          )
        )
      )
    );
  }

  search.addEventListener("input", () => draw());

  (async () => {
    const saved = cache.playlists.get(item.url);
    if (saved) {
      channels = saved.channels;
      guide = saved.guide;
      draw();
      return;
    }
    body.append(h("div.live-loading", {}, h("span.spinner")));
    let parsed;
    try {
      parsed = parseM3u(await readText(item.url));
    } catch (_) {
      if (!alive) return;
      fill(
        body,
        emptyState(
          "This playlist didn't load",
          "The link may be wrong, or its site doesn't let apps read it.",
          "tv"
        )
      );
      return;
    }
    if (!alive) return;
    channels = parsed.channels;
    cache.playlists.set(item.url, { channels, guide });
    draw();
    const guideUrl = item.guide || parsed.guide;
    if (!guideUrl) return;
    try {
      const ids = new Set(channels.map((c) => c.tvgId).filter(Boolean));
      const data = parseXmltv(await readText(guideUrl), {
        from: Date.now() - 3600000,
        to: Date.now() + 12 * 3600000
      });
      const out = {};
      for (const [id, list] of Object.entries(data.programmes)) {
        if (ids.has(id)) out[id] = list;
        for (const n of data.names[id] || []) out[nameKey(n)] ||= list;
      }
      guide = out;
      cache.playlists.set(item.url, { channels, guide });
      if (alive) draw();
    } catch (_) {
      /* no guide: the channels still play */
    }
  })();

  return {
    el: root,
    destroy() {
      alive = false;
    }
  };
}
