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

test("reportDue: every 10 s while playing, 30 s paused, and at once when play or pause changes", () => {
  const last = { at: 1000, playing: true };
  assert.equal(reportDue(null, { playing: true }, 1000), true);
  assert.equal(reportDue(last, { playing: true }, 9000), false);
  assert.equal(reportDue(last, { playing: true }, 11000), true);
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
