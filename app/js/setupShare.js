// Share your setup with a friend: one link that carries this profile's
// add-ons (in order, with the ones turned off) and the app's settings, and,
// if you choose, your TMDB and MDBList keys.
// - Everything travels after the "#" of the link, so it never reaches a
//   server (GitHub Pages doesn't see it, and link previews leave it off).
// - On the friend's phone the link is picked up as the app opens, taken out
//   of the address straight away, and only used once they confirm which
//   profile it goes to.
// - Add-on links can hold your own logins (a Real-Debrid key, for example),
//   so the share sheet names those add-ons before you send it.
import { h } from "./dom.js";
import { store, DEFAULT_ADDONS } from "./store.js";
import { allPrefs, importPrefs } from "./prefs.js";
import { loadAllAddons } from "./addons.js";
import { openSheet, toast } from "./sheet.js";
import {
  KEY_PREF,
  carriesLogin,
  decodeSetup,
  encodeSetup,
  hostOf,
  isSharedPref,
  keyLabel
} from "./setupShareCore.js";

export { carriesLogin, cleanSetup, decodeSetup, encodeSetup, hostOf } from "./setupShareCore.js";

const PENDING_KEY = "nuvioTouch.pendingSetup";
// Chat apps sometimes stick a full stop, a bracket or tracking bits on the end
// of a link: only the code itself is kept. A link with no code left is still
// taken (and reported as unreadable) rather than silently ignored.
const HASH_RE = /^#setup=([A-Za-z0-9_-]{0,60000})/;

// --- Picking a link up as the app opens ------------------------------------------------

function capture() {
  const match = String(location.hash || "").match(HASH_RE);
  if (!match) return false;
  try {
    localStorage.setItem(PENDING_KEY, match[1] || "-");
  } catch (_) {
    /* storage blocked: nothing to offer */
  }
  // Take it out of the address (and history) at once. With no hash left the
  // router shows Home.
  history.replaceState(history.state, "", location.pathname + location.search);
  return true;
}
capture();
// A link opened while the app is already open. This listener is added before
// the router's (main.js imports this file first), so the router never sees
// "#setup=…" as a page.
const recapture = () => {
  if (capture()) setTimeout(offerPendingSetup, 400);
};
window.addEventListener("popstate", recapture);
window.addEventListener("hashchange", recapture);

function pending() {
  try {
    return localStorage.getItem(PENDING_KEY) || "";
  } catch (_) {
    return "";
  }
}
function clearPending() {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch (_) {
    /* ignore */
  }
}

// --- Using a setup -----------------------------------------------------------------------

export function applySetup(setup, profileId) {
  store.saveProfileAddons(profileId, setup.addons, setup.disabled);
  // A Nuvio account profile uploads its new add-ons too.
  window.dispatchEvent(new CustomEvent("nuvio:data", { detail: { kind: "addons", profileId } }));
  const settings = Object.keys(setup.prefs || {}).length ? importPrefs(setup.prefs) : 0;
  window.dispatchEvent(new Event("nuvio:addons-changed"));
  return settings;
}

let offering = false;
// Called whenever Home shows with a profile chosen. Asks first.
export async function offerPendingSetup() {
  const code = pending();
  const profile = store.activeProfile();
  if (!code || !profile || offering) return;
  offering = true;
  const setup = await decodeSetup(code);
  if (!setup) {
    clearPending();
    offering = false;
    toast("That setup link couldn't be read. Ask for a new one.");
    return;
  }
  const who = setup.from || "your friend";
  const keys = Object.keys(setup.prefs).filter((k) => KEY_PREF.test(k) && setup.prefs[k]);
  const hosts = [...new Set(setup.addons.map(hostOf))];
  const sheet = openSheet({
    title: `Add ${who}'s setup to ${profile.name}?`,
    onClose: () => {
      // Closed without an answer (or by a page change): asked again the
      // next time Home shows, until Add or Not now.
      offering = false;
    },
    content: h(
      "div.form.setup-share",
      {},
      h(
        "p.form-hint",
        {},
        `${setup.addons.length} add-on${setup.addons.length === 1 ? "" : "s"}`,
        Object.keys(setup.prefs).length ? " and the app's settings" : "",
        keys.length ? ` (with ${who}'s ${[...new Set(keys.map(keyLabel))].join(" and ")} key)` : "",
        `. ${profile.name}'s add-ons are replaced by these. Library, progress and stats stay as they are.`
      ),
      h(
        "ul.setup-share-list",
        {},
        hosts.slice(0, 12).map((host) => h("li", {}, host)),
        hosts.length > 12 ? h("li.muted", {}, `and ${hosts.length - 12} more`) : null
      ),
      h(
        "div.form-actions",
        {},
        h(
          "button.pill-button.is-ghost",
          {
            type: "button",
            onclick: () => {
              clearPending();
              sheet.close();
            }
          },
          "Not now"
        ),
        h(
          "button.play-button",
          {
            type: "button",
            onclick: () => {
              clearPending();
              applySetup(setup, profile.id);
              sheet.close();
              toast(
                `Added ${setup.addons.length} add-on${setup.addons.length === 1 ? "" : "s"} to ${profile.name}`
              );
              // Start fresh so every screen loads the new add-ons and settings.
              setTimeout(() => location.reload(), 900);
            }
          },
          h("span", {}, `Add to ${profile.name}`)
        )
      )
    )
  });
}

// --- Sharing -------------------------------------------------------------------------------

export function appLink(code) {
  // The touch app's own folder, whatever page it's on.
  const base = new URL("./", location.href.split("#")[0]).href;
  return `${base}#setup=${code}`;
}

export function openShareSetup(addons) {
  const profile = store.activeProfile();
  const urls = store.addonUrls();
  if (!urls.length) {
    toast("Add an add-on first, then share your setup.");
    return;
  }
  const disabled = [...store.disabledAddons()].filter((u) => urls.includes(u));
  const nameOf = (url, list = addons) =>
    list?.find((a) => a.url === url)?.manifest?.name || hostOf(url);
  const loginUrls = urls.filter(carriesLogin);
  const withLogins = loginUrls.map((url) => nameOf(url));
  const prefs = Object.fromEntries(Object.entries(allPrefs()).filter(([k]) => isSharedPref(k)));
  const keyNames = Object.keys(prefs).filter((k) => KEY_PREF.test(k) && prefs[k]);
  let includeKeys = keyNames.length > 0;

  // The link is made ahead of the tap: Safari only lets Share and Copy run
  // straight from a tap, not after waiting on something else.
  let link = "";
  let building = null;
  function build() {
    const shared = Object.fromEntries(
      Object.entries(prefs).filter(([k]) => includeKeys || !KEY_PREF.test(k))
    );
    link = "";
    building = encodeSetup({
      v: 1,
      from: profile?.name || "",
      addons: urls,
      disabled,
      prefs: shared
    }).then((code) => {
      link = appLink(code);
      return link;
    });
    return building;
  }
  build();

  const keysRow = keyNames.length
    ? h(
        "label.setup-share-check",
        {},
        h("input", {
          type: "checkbox",
          checked: true,
          onchange: (event) => {
            includeKeys = event.currentTarget.checked;
            build();
          }
        }),
        h(
          "span",
          {},
          `Include my ${[...new Set(keyNames.map(keyLabel))].join(" and ")} key${keyNames.length === 1 ? "" : "s"}`
        )
      )
    : null;

  // Opened from the Profile page, the add-ons' names aren't known yet: show
  // the sites first, then the names once the (usually cached) manifests load.
  const loginNames = h("span.setup-share-names", {}, withLogins.join(", "));
  if (!addons && loginUrls.length) {
    loadAllAddons()
      .then((list) => {
        loginNames.textContent = loginUrls.map((url) => nameOf(url, list)).join(", ");
      })
      .catch(() => {});
  }

  const status = h("div.form-hint.setup-share-status");
  let linkBox = null;
  function showLinkBox(text) {
    status.textContent = "Couldn't copy here. Press and hold the link to copy it:";
    if (!linkBox) {
      linkBox = h("textarea.text-field.setup-share-link", { readonly: true, rows: 3 });
      status.after(linkBox);
    }
    linkBox.value = text;
    linkBox.focus();
    linkBox.select();
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = "";
      toast("Link copied. Paste it to your friend.");
    } catch (_) {
      showLinkBox(text);
    }
  }
  const ready = async () => link || building;

  const sheet = openSheet({
    title: "Share your setup",
    content: h(
      "div.form.setup-share",
      {},
      h(
        "p.form-hint",
        {},
        `Sends a link with this profile's ${urls.length} add-on${urls.length === 1 ? "" : "s"} and your app settings. Your friend opens it on their phone, picks their profile and taps Add. Their library and progress stay their own.`
      ),
      withLogins.length
        ? h(
            "p.form-hint.setup-share-warn",
            {},
            h("b", {}, "These links carry your own logins: "),
            loginNames,
            ". Your friend will stream through your accounts (a Real-Debrid key, for example). Some debrid services block an account that's used in two places at once. Only send it to someone you trust, and not in a group."
          )
        : null,
      keysRow,
      status,
      h(
        "div.form-actions",
        {},
        h(
          "button.pill-button.is-ghost",
          {
            type: "button",
            onclick: async () => copy(await ready())
          },
          "Copy link"
        ),
        h(
          "button.play-button",
          {
            type: "button",
            onclick: async () => {
              const text = await ready();
              if (navigator.share) {
                try {
                  await navigator.share({ title: "Nuvio setup", url: text });
                  sheet.close();
                  return;
                } catch (error) {
                  if (error?.name === "AbortError") return;
                }
              }
              copy(text);
            }
          },
          h("span", {}, "Share link")
        )
      )
    )
  });
}

// A profile's add-ons as this device keeps them: its own list, or else the
// device-wide one (with its own list of add-ons turned off).
function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(`nuvioTouch.${key}`);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}
function addonsOf(profileId) {
  const own = store.readForProfile(profileId, "addons", null);
  if (Array.isArray(own)) {
    return { urls: own, disabled: store.readForProfile(profileId, "addonsDisabled", []) || [] };
  }
  return { urls: readJSON("addons", DEFAULT_ADDONS), disabled: readJSON("addonsDisabled", []) };
}

// Copy add-ons from another profile on this device (for a friend's profile
// made next to yours).
export function openCopyFromProfile(onDone) {
  const me = store.activeProfile();
  if (!me) return;
  const others = store.profiles().filter((p) => p.id !== me.id);
  const sheet = openSheet({
    title: `Copy add-ons to ${me.name}`,
    content: h(
      "div.form.setup-share",
      {},
      h(
        "p.form-hint",
        {},
        `Replaces ${me.name}'s add-ons with another profile's, in the same order.`
      ),
      h(
        "div.option-list.setup-share-profiles",
        {},
        others.map((p) => {
          const { urls, disabled } = addonsOf(p.id);
          const count = `${urls.length} add-on${urls.length === 1 ? "" : "s"}`;
          return h(
            "button.option",
            {
              type: "button",
              disabled: !urls.length,
              onclick: () => {
                const off = disabled.filter((u) => urls.includes(u));
                applySetup({ addons: urls, disabled: off }, me.id);
                sheet.close();
                toast(`Copied ${count} from ${p.name}`);
                onDone?.();
              }
            },
            h("span", {}, p.name),
            h("span.option-hint", {}, count)
          );
        })
      )
    )
  });
}
