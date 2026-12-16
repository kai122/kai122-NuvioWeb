// "Continue here": move what you're watching between the TV, iPad and phone.
//
// - The player reports where it is to the account's cast room on the
//   "nuvio-sync" worker (relay/sync-worker.js): every 5 s playing, every
//   30 s paused, on a seek, and when it closes.
// - Other devices on the same account and profile see a banner, "Watching
//   on your TV, Show · S1 E2 · 23:14", with Continue here. The TV learns of
//   it from its Play on TV poll (cast.js), the iPad and phone ask every 10 s
//   while Nuvio is open and on screen.
// - Continue here starts the same stream 3 s before the live position, and
//   the first device pauses and closes its player on its next report.
// A record is dropped once its device has gone quiet for 3 minutes.
// Keep this file free of newer syntax: it runs in the TV's Chrome 100.
import { store } from "../store.js";
import { toast } from "../sheet.js";
import { h } from "../dom.js";
import { parseRoute, onRoute } from "../router.js";
import { isTvMode } from "../tvCore.js";
import {
  SYNC_BASE,
  canCast,
  castPayload,
  castPlayback,
  deviceLabel,
  handoffLines,
  profileIndex,
  reportDue,
  resumeFrom
} from "../castCore.js";
import { account, accessToken, renewAccessToken, clientId } from "./nuvioAccount.js";

const PEEK_MS = 10000;
const HANDED_EVENT = "nuvio:handedover";

// The TV's Play on TV poll heard that another device took over (sooner
// than the player's own next report would).
export function handedOver(name, session = "") {
  window.dispatchEvent(
    new CustomEvent(HANDED_EVENT, {
      detail: { name: String(name || ""), session: String(session || "") }
    })
  );
}

async function post(path, payload) {
  const body = JSON.stringify(payload);
  const send = (token) =>
    fetch(`${SYNC_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body
    });
  let res = await send(accessToken());
  if (res.status === 401) res = await send(await renewAccessToken());
  // Never put the body in an error: it holds the stream link.
  if (!res.ok) throw new Error(`Continue here ${res.status}`);
  return res.json();
}

function profile() {
  return account() ? profileIndex(store.activeProfileId) : 0;
}

export function myName() {
  return deviceLabel(navigator.userAgent, isTvMode(), navigator.maxTouchPoints || 0);
}

// --- On the playing device ----------------------------------------------------------

// One reporter per player. onHandedTo(name) runs when another device took
// over, so the player can pause and close.
export function createHandoffReporter(playback, { onHandedTo }) {
  const session = Math.random().toString(36).slice(2, 14) + Date.now().toString(36);
  let last = null;
  let sent = false;
  let busy = false;
  let inFlight = null; // the report on its way, if any
  let done = false;
  const usable = () => !done && profile() > 0 && canCast(playback);
  let again = false; // a forced report waiting for the one in flight
  const onHanded = (event) => {
    if (!sent || done) return;
    const was = event.detail.session;
    if (was && was !== session) return; // a note for an earlier player
    done = true;
    onHandedTo(event.detail.name || "other device");
  };
  window.addEventListener(HANDED_EVENT, onHanded);

  function report({ position, duration, playing }, force) {
    if (!usable()) return;
    if (busy) {
      if (force) again = true;
      return;
    }
    const now = Date.now();
    if (!force && !reportDue(last, { playing }, now)) return;
    last = { at: now, playing };
    busy = true;
    const { playback: payload } = castPayload(playback, {});
    inFlight = post("/cast/now", {
      profile: profile(),
      device: clientId(),
      session,
      name: myName(),
      position: Math.max(0, Math.min(Number(position) || 0, 86400)),
      duration: Number(duration) > 0 ? Math.min(Number(duration), 86400) : 0,
      playing: !!playing,
      playback: payload
    })
      .then((answer) => {
        sent = true;
        if (answer && answer.handedTo && !done) {
          done = true;
          onHandedTo(answer.handedTo);
        }
      })
      .catch(() => {
        last = null; // try again on the next tick
      })
      .finally(() => {
        busy = false;
        inFlight = null;
        if (again) {
          again = false;
          last = null; // the next tick sends at once
        }
      });
  }

  // The player closed: clear the record (only this device's own). A report
  // still on its way could land after the stop and bring the record back,
  // so the stop goes once it has landed (also when it was the first one).
  function stop() {
    const pending = inFlight;
    const wasSent = sent;
    done = true;
    window.removeEventListener(HANDED_EVENT, onHanded);
    const who = profile();
    if ((!wasSent && !pending) || who <= 0) return;
    const send = () =>
      post("/cast/now", { profile: who, device: clientId(), session, stopped: true }).catch(
        () => {}
      );
    if (pending) pending.then(send);
    else send();
  }

  return { report, stop };
}

// --- On the other devices -----------------------------------------------------------

let banner = null;
let current = null; // the summary shown
let dismissed = ""; // key of a banner closed with ×
let taking = false;

const keyOf = (now) => (now ? `${now.name}|${now.videoId || now.title}` : "");
const onPlayer = () => parseRoute().name === "play";

function hideBanner() {
  if (banner) banner.classList.add("is-hidden");
}

async function takeOver() {
  if (taking) return;
  taking = true;
  try {
    const answer = await post("/cast/take", {
      profile: profile(),
      device: clientId(),
      name: myName()
    });
    const item = answer && answer.item;
    const playback = item
      ? castPlayback({ startAt: resumeFrom(item.startAt), playback: item.playback })
      : null;
    if (!playback) {
      toast("It stopped playing there. Nothing to continue.");
      showHandoff(null);
      return;
    }
    showHandoff(null);
    const { startPlayback } = await import("../screens/streams.js");
    startPlayback(playback, { replace: onPlayer() });
  } catch (_) {
    toast("Couldn't reach your other device. Try again.");
  } finally {
    taking = false;
  }
}

let headEl = null;
let detailEl = null;

// Built once and then only its text changes, so the remote's focus and a
// tap in progress stay on the button while the TV's poll updates it.
function render(now) {
  const lines = handoffLines(now);
  if (!banner) {
    headEl = h("span.handoff-head");
    detailEl = h("span.handoff-detail");
    banner = h(
      "div.handoff-bar.is-hidden",
      { role: "status" },
      h(
        "button.handoff-main",
        { type: "button", onclick: () => takeOver() },
        h("span.handoff-text", {}, headEl, detailEl),
        h("span.handoff-go", {}, "Continue here")
      ),
      h(
        "button.handoff-close",
        {
          type: "button",
          "aria-label": "Hide",
          onclick: () => {
            dismissed = keyOf(current);
            hideBanner();
          }
        },
        "×"
      )
    );
    document.body.appendChild(banner);
  }
  if (headEl.textContent !== lines.head) headEl.textContent = lines.head;
  if (detailEl.textContent !== lines.detail) detailEl.textContent = lines.detail;
  banner.classList.remove("is-hidden");
}

// Shows, updates or hides the banner for what another device is playing
// (null hides it). Hidden on the player and once closed for that item.
export function showHandoff(now) {
  current = now || null;
  if (!current || onPlayer() || dismissed === keyOf(current) || profile() <= 0) {
    hideBanner();
    return;
  }
  render(current);
}

// --- Asking on the iPad and phone (the TV asks in its Play on TV poll) ---------------

let peekTimer = null;
let peeking = false;

async function peek() {
  peekTimer = null;
  if (isTvMode() || document.visibilityState !== "visible") return; // resumes when shown
  if (onPlayer()) hideBanner();
  else if (account() && profile() > 0) {
    try {
      const answer = await post("/cast/peek", {
        profile: profile(),
        device: clientId(),
        name: myName()
      });
      showHandoff((answer && answer.now) || null);
    } catch (_) {
      /* try again next time */
    }
  }
  // The page may have been hidden and shown again while we waited, which
  // already set a new timer; don't start a second loop.
  if (peekTimer === null && document.visibilityState === "visible") {
    peekTimer = setTimeout(peek, PEEK_MS);
  }
}

export function startHandoffWatch() {
  if (peeking || isTvMode()) return;
  peeking = true;
  clearTimeout(peekTimer);
  peekTimer = setTimeout(peek, 500);
}

document.addEventListener("visibilitychange", () => {
  if (!peeking) return;
  clearTimeout(peekTimer);
  peekTimer = null;
  if (document.visibilityState === "visible") peekTimer = setTimeout(peek, 300);
});
// The router moves with pushState, which fires no hashchange.
onRoute(() => {
  if (onPlayer()) hideBanner();
  else if (current) showHandoff(current);
});
