// Talks to the Nuvio AI worker (relay/ai-worker.js) on Cloudflare's free
// Workers AI allowance. Only titles, years and kinds of shows (for picks), or a
// few viewing numbers (for the month summary) are sent. Never links, accounts,
// add-on addresses or keys.
import { pref } from "../prefs.js";

const DEFAULT_URL = "https://nuvio-ai.nuvio-ff2c9472.workers.dev";

export function aiEnabled() {
  return !!pref("ai.on", true);
}

function baseUrl() {
  const own = String(pref("ai.url", "") || "").trim();
  const url = own || DEFAULT_URL;
  return /^https:\/\//.test(url) ? url.replace(/\/+$/, "") : DEFAULT_URL;
}

async function post(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    let response;
    try {
      response = await fetch(baseUrl() + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal
      });
    } catch (_) {
      // No internet, or no answer in time: the browser's own wording
      // ("Failed to fetch", "signal is aborted") means nothing to people.
      throw new Error(
        navigator.onLine === false
          ? "You're offline. Try again when you're connected."
          : "The AI couldn't be reached. Try again later."
      );
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `AI ${response.status}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// likes: [{ t: title, k: "tv"|"movie", y: year }], avoid: [title]
export async function getPicks({ likes, avoid = [] }) {
  const data = await post("/picks", { likes: likes.slice(0, 20), avoid: avoid.slice(0, 60) });
  return Array.isArray(data.picks) ? data.picks : [];
}

export async function getSummary(stats) {
  const data = await post("/summary", { stats });
  return String(data.text || "").trim();
}
