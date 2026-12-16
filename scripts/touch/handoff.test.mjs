// Tests for the app side of "Continue here" in app/js/castCore.js: what a
// device calls itself, when a playing device reports, and the banner text.
import test from "node:test";
import assert from "node:assert/strict";
import { deviceLabel, reportDue, handoffLines, resumeFrom } from "../../app/js/castCore.js";

test("deviceLabel names the TV, iPad (also iPadOS's desktop agent), iPhone and phones", () => {
  assert.equal(deviceLabel("Mozilla/5.0 VIDAA/7", true, 0), "TV");
  assert.equal(deviceLabel("Mozilla/5.0 (iPad; CPU OS 18_0)", false, 5), "iPad");
  assert.equal(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", false, 5), "iPad");
  assert.equal(
    deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", false, 0),
    "computer"
  );
  assert.equal(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)", false, 5), "iPhone");
  assert.equal(deviceLabel("Mozilla/5.0 (Linux; Android 14) Mobile", false, 5), "phone");
});

test("reportDue: every 5 s while playing, 30 s paused, and at once when play or pause changes", () => {
  const last = { at: 1000, playing: true };
  assert.equal(reportDue(null, { playing: true }, 1000), true);
  assert.equal(reportDue(last, { playing: true }, 5000), false);
  assert.equal(reportDue(last, { playing: true }, 6000), true);
  assert.equal(reportDue(last, { playing: false }, 2000), true);
  const paused = { at: 1000, playing: false };
  assert.equal(reportDue(paused, { playing: false }, 20000), false);
  assert.equal(reportDue(paused, { playing: false }, 31000), true);
});

test("handoffLines says where it plays, what it is and the time", () => {
  const lines = handoffLines({
    name: "TV",
    playing: true,
    position: 23 * 60 + 14,
    title: "Show One",
    season: 1,
    episode: 2
  });
  assert.equal(lines.head, "Watching on your TV");
  assert.equal(lines.detail, "Show One · S1 E2 · 23:14");
  const movie = handoffLines({ name: "iPad", playing: false, position: 3725, title: "Film" });
  assert.equal(movie.head, "Paused on your iPad");
  assert.equal(movie.detail, "Film · 1:02:05");
});

test("resumeFrom goes back 3 seconds so a line isn't missed", () => {
  assert.equal(resumeFrom(605.4), 602.4);
  assert.equal(resumeFrom(1), 0);
});

// --- The playing device's reporter (app/js/services/handoff.js) ----------------------
// Run with small stand-ins for the browser, signed in, on Nuvio profile 1.

function fakeStorage() {
  const store = {};
  const methods = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
    removeItem: (k) => {
      delete store[k];
    }
  };
  for (const [name, fn] of Object.entries(methods)) {
    Object.defineProperty(store, name, { value: fn, enumerable: false });
  }
  return store;
}

globalThis.localStorage = fakeStorage();
globalThis.sessionStorage = fakeStorage();
globalThis.window = new EventTarget();
globalThis.location = { hash: "#/play" };
globalThis.document = Object.assign(new EventTarget(), {
  visibilityState: "visible",
  documentElement: {
    style: { setProperty() {} },
    classList: { contains: () => false, toggle() {} }
  },
  querySelector: () => null
});
localStorage.setItem("nuvioTouch.account", JSON.stringify({ accessToken: "token-1" }));

// Each request waits until the test answers it. (Not put back afterwards:
// the tests above have already run by the time these imports finish.)
const sent = [];
globalThis.fetch = (url, init) =>
  new Promise((resolve) => {
    sent.push({
      body: JSON.parse(init.body),
      answer: (body = { ok: true }) => resolve(new Response(JSON.stringify(body)))
    });
  });

const { store } = await import("../../app/js/store.js");
const { createHandoffReporter } = await import("../../app/js/services/handoff.js");
store.activeProfileId = "nuvio-1";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const playing = { position: 10, duration: 100, playing: true };
const reporter = () =>
  createHandoffReporter(
    { url: "https://cdn.example/v.mp4", name: "Film", type: "movie", videoId: "tt1" },
    { onHandedTo() {} }
  );

test("closing the player while its first report is on its way still clears it", async () => {
  sent.length = 0;
  const r = reporter();
  r.report(playing, true);
  assert.equal(sent.length, 1);
  r.stop();
  sent[0].answer();
  await tick();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].body.stopped, true);
  assert.equal(sent[1].body.session, sent[0].body.session);
});

test("the stop waits for a report on its way, so it's the last word", async () => {
  sent.length = 0;
  const r = reporter();
  r.report(playing, true);
  sent[0].answer();
  await tick();
  r.report({ ...playing, position: 20 }, true);
  assert.equal(sent.length, 2);
  r.stop();
  assert.equal(sent.length, 2); // not before the report lands
  sent[1].answer();
  await tick();
  assert.equal(sent.length, 3);
  assert.equal(sent[2].body.stopped, true);
});

test("a player that never reported sends no stop", async () => {
  sent.length = 0;
  reporter().stop();
  await tick();
  assert.equal(sent.length, 0);
});
