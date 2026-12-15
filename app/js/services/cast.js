// Play on TV: the iPad leaves a stream in the account's cast room on the
// "nuvio-sync" worker (relay/sync-worker.js), and Nuvio on the TV, signed in
// to the same account, picks it up within a few seconds and plays it.
//
// - iPad (not TV mode): sendToTv() from the player's toolbar or a source row.
// - TV (TV mode): startCastReceiver() asks the worker every 3 s while Nuvio is
//   open and on screen. Only Nuvio account profiles ("nuvio-N") take part, and
//   a TV only gets what was sent from the same profile.
// Keep this file free of newer syntax: it runs in the TV's Chrome 100.
import { store } from "../store.js";
import { toast } from "../sheet.js";
import { parseRoute } from "../router.js";
import { isTvMode } from "../tvCore.js";
import { castPayload, castPlayback, profileIndex, SYNC_BASE } from "../castCore.js";
import { startPlayback } from "../screens/streams.js";
import { account, accessToken, renewAccessToken, clientId } from "./nuvioAccount.js";
import { showHandoff, handedOver } from "./handoff.js";

const POLL_MS = 3000;
const SLOW_POLL_MS = 30000;
const FAILS_BEFORE_SLOW = 3;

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
  if (!res.ok) throw new Error(`Play on TV ${res.status}`);
  return res.json();
}

// The iPad can send: signed in, not the TV itself, on a Nuvio account profile.
export function castAvailable() {
  return !!account() && !isTvMode() && profileIndex(store.activeProfileId) > 0;
}

// Sends a stream to the TV. tv says whether a TV asked in the last 15 s, so
// the caller can tell the user to open Nuvio on the TV first.
export async function sendToTv(playback, { startAt = 0 } = {}) {
  try {
    if (!castAvailable()) throw new Error("Play on TV isn't available");
    const answer = await post("/cast/send", {
      profile: profileIndex(store.activeProfileId),
      device: clientId(),
      name: "iPad",
      ...castPayload(playback, { startAt })
    });
    return { ok: true, tv: !!answer?.tv };
  } catch (error) {
    return { ok: false, tv: false, error: error?.message || "Couldn't send" };
  }
}

// Sends and tells the user how it went (player toolbar and source rows).
export async function playOnTv(playback, { startAt = 0 } = {}) {
  const result = await sendToTv(playback, { startAt });
  if (!result.ok) toast("Couldn't reach your TV. Try again.");
  else toast(result.tv ? "Sent to your TV" : "Sent. Open Nuvio on your TV to play it.");
  return result;
}

// --- On the TV -------------------------------------------------------------------
let started = false;
let timer = null;
let busy = false;
let fails = 0;

// Signing in happens on the profile picker, in the sign-in sheet.
const signingIn = () =>
  parseRoute().name === "profiles" || !!document.querySelector(".signin-body");

function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(poll, ms);
}

async function poll() {
  timer = null;
  if (!isTvMode() || !account()) {
    // Signed out: stop. Coming back to the app starts it again if signed in.
    started = false;
    return;
  }
  if (document.visibilityState !== "visible") return; // resumes on visibilitychange
  const profile = profileIndex(store.activeProfileId);
  if (busy || !profile || signingIn()) {
    schedule(POLL_MS);
    return;
  }
  busy = true;
  try {
    const answer = await post("/cast/poll", { profile, device: clientId(), name: "TV" });
    fails = 0;
    // What the iPad or phone is playing, for the TV's Continue here banner.
    showHandoff(answer?.now || null);
    if (answer?.handedTo) handedOver(answer.handedTo, answer.handedSession);
    const playback = castPlayback(answer?.item);
    if (playback && account()) {
      toast("Playing from your iPad");
      startPlayback(playback, { replace: parseRoute().name === "play" });
    }
  } catch (_) {
    fails += 1;
  } finally {
    busy = false;
  }
  if (started) schedule(fails >= FAILS_BEFORE_SLOW ? SLOW_POLL_MS : POLL_MS);
}

// Starts asking for items on the TV. Does nothing on the iPad or signed out.
export function startCastReceiver() {
  if (started || !isTvMode() || !account()) return;
  started = true;
  fails = 0;
  schedule(0);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") {
    clearTimeout(timer);
    timer = null;
    return;
  }
  if (started) schedule(0);
  else startCastReceiver();
});
