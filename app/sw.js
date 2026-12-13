// Service worker: keeps a copy of this app's own files on the device so the
// Home Screen app always opens, even on a slow or missing connection.
// - Only the app's own files (this folder and ../assets) are handled; add-on,
//   TMDB, Nuvio account and video requests go straight to the network and are
//   never stored here.
// - Every file is fetched fresh first, so a new version arrives on the next
//   launch and old and new files are never mixed. The saved copy is used only
//   if the network fails or takes longer than a few seconds.
// - Every file the app needs is saved when a new version installs, so the
//   Home Screen app opens with no internet at all (for watching downloads).
// - Posters and backgrounds of downloaded titles are kept too (downloads.js
//   saves them), and handed back when an image can't load.
// The deploy replaces "dev" with the commit, so each release starts clean,
// and fills FILES with the list of the app's files.
const VERSION = "dev";
const CACHE = `nuvio-touch-${VERSION}`;
const SHELL = ["./", "styles.css", "tokens.css", "env.js", "manifest.json", "js/main.js"];
const FILES = [];
const ART_CACHE = "nuvio-downloads-art"; // see downloads.js
const TIMEOUT_MS = 4000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        // One file failing mustn't stop the rest from being saved.
        Promise.allSettled(
          [...new Set([...SHELL, ...FILES])].map((path) =>
            fetch(new Request(path, { cache: "no-cache" })).then((response) =>
              response.ok ? cache.put(path, response) : null
            )
          )
        )
      )
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("nuvio-touch-") && k !== CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

const scopeUrl = new URL(self.registration.scope);
const appRoot = new URL("../", scopeUrl).href; // the app plus ../assets (icons, logo, fonts)

function isOwnFile(url) {
  return (
    url.origin === scopeUrl.origin &&
    url.href.startsWith(appRoot) &&
    !url.pathname.endsWith("/sw.js")
  );
}

async function fromCache(request) {
  const cache = await caches.open(CACHE);
  return (
    (await cache.match(request, { ignoreSearch: true })) ||
    (request.mode === "navigate" ? await cache.match("./") : undefined)
  );
}

async function networkFirst(request) {
  // No connection at all (flight mode): straight from the saved copy.
  if (self.navigator.onLine === false) {
    const cached = await fromCache(request);
    if (cached) return cached;
  }
  const cache = await caches.open(CACHE);
  // "no-cache" asks the server every time (a quick "not changed" when nothing
  // is new), so a fix is picked up at once rather than after the browser's
  // own 10-minute cache runs out.
  const network = fetch(new Request(request.url, { cache: "no-cache" })).then(async (response) => {
    if (response.ok && response.type === "basic" && !response.redirected) {
      cache.put(request, response.clone());
      return response;
    }
    // A Wi-Fi sign-in page (planes, hotels) answers every request with its
    // own page: use the saved copy of the app instead, when there is one.
    return (await fromCache(request)) || response;
  });
  let timer;
  const slow = new Promise((resolve) => {
    timer = setTimeout(async () => resolve(await fromCache(request)), TIMEOUT_MS);
  });
  try {
    const first = await Promise.race([network, slow]);
    if (first) return first;
    return await network; // slow, but nothing saved yet: keep waiting
  } catch (error) {
    const cached = await fromCache(request);
    if (cached) return cached;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// Pictures from other sites: from the internet as usual; with none, the copy
// saved for a download (if any).
async function imageWithFallback(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const cache = await caches.open(ART_CACHE);
    const saved = await cache.match(request.url);
    if (saved) return saved;
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || request.headers.has("range")) return;
  const url = new URL(request.url);
  if (isOwnFile(url)) {
    event.respondWith(networkFirst(request));
  } else if (request.destination === "image" && /^https?:$/.test(url.protocol)) {
    event.respondWith(imageWithFallback(request));
  }
});

// ---- New-episode notifications ------------------------------------------------
// The alerts worker sends an empty push; ask it what's new and show it.
const CONFIG_CACHE = "nuvio-config";

async function relayUrl() {
  const cache = await caches.open(CONFIG_CACHE);
  const hit = await cache.match("alerts-relay");
  return hit ? (await hit.text()).trim() : "";
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function pendingItems() {
  const relay = await relayUrl();
  const sub = await self.registration.pushManager.getSubscription();
  if (!relay || !sub) return [];
  const id = await sha256Hex(sub.endpoint);
  const response = await fetch(`${relay}/pending?id=${id}`, { cache: "no-store" });
  const data = response.ok ? await response.json() : null;
  return Array.isArray(data?.items) ? data.items : [];
}

const icon = new URL("../assets/pwa/icon-192.png", self.registration.scope).href;

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let items = [];
      try {
        items = await pendingItems();
      } catch (_) {
        /* show the general message below */
      }
      // iOS requires a visible notification for every push.
      if (!items.length) {
        return self.registration.showNotification("Nuvio", {
          body: "New episodes are out for your shows.",
          icon,
          tag: "nuvio-new",
          data: { hash: "#/home" }
        });
      }
      const shown = items.slice(-4);
      for (const item of shown) {
        if (item.test) {
          await self.registration.showNotification("Nuvio", {
            body: "Notifications are working.",
            icon,
            tag: "nuvio-test",
            data: { hash: "#/home" }
          });
          continue;
        }
        const label = `S${item.season} E${item.episode}${item.title ? ` · ${item.title}` : ""}`;
        await self.registration.showNotification(`New episode: ${item.name || "Your show"}`, {
          body: label,
          icon,
          tag: `nuvio-${item.id}`,
          data: { hash: `#/detail/series/${encodeURIComponent(item.id)}` }
        });
      }
    })()
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const hash = String(event.notification.data?.hash || "#/home");
  const target = new URL(hash.startsWith("#/") ? hash : "#/home", self.registration.scope).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (client.url.startsWith(self.registration.scope)) {
          await client.focus();
          return client.navigate(target).catch(() => client.postMessage({ hash }));
        }
      }
      return self.clients.openWindow(target);
    })()
  );
});
