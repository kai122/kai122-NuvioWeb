// Tests for app/js/subSyncCore.js: matching subtitle lines to the speech
// heard, to find how late or early they are.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createSpeechLog,
  speechBandLevel,
  findSubtitleDelay,
  describeDelay,
  delayKey,
  rememberDelay,
  BIN_S
} from "../../app/js/subSyncCore.js";

// Repeatable random numbers.
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}
const gauss = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

// A film's worth of subtitle lines: short lines, short gaps, and now and
// then a scene with no talking.
function makeCues(r, length = 1200) {
  const cues = [];
  let t = 5;
  while (t < length) {
    if (r() < 0.06) {
      t += 15 + r() * 45;
      continue;
    }
    const d = 0.8 + r() * 4.2;
    cues.push({ start: t, end: t + d });
    t += d + 0.15 + (r() < 0.7 ? r() * 2 : r() * 8);
  }
  return cues;
}

// What the analyser hears: speech where the lines are (moved by `delay`,
// starting a little after the line and stopping before it goes), music and
// effects in some scenes, talking with no subtitle now and then, noise, and
// a third of the measurements missed.
function makeHeard(r, cues, delay, from, seconds) {
  const log = createSpeechLog();
  const scenes = [];
  for (let t = from; t < from + seconds;) {
    const d = 5 + r() * 30;
    scenes.push({ a: t, b: t + d, level: r() < 0.4 ? -42 + gauss(r) * 6 : -58 });
    t += d;
  }
  const speech = cues.map((c) => ({
    a: c.start + delay + 0.2 + gauss(r) * 0.25,
    b: c.end + delay - r() * 0.9
  }));
  for (let i = 0; i < seconds / 40; i += 1) {
    const a = from + r() * seconds;
    speech.push({ a, b: a + 1 + r() * 3, quiet: true });
  }
  for (let t = from; t < from + seconds; t += BIN_S) {
    if (r() < 0.35) continue;
    const scene = scenes.find((x) => t >= x.a && t < x.b);
    const base = (scene ? scene.level : -58) + gauss(r) * 4;
    const talk = speech.find((x) => t >= x.a && t < x.b);
    let db = base;
    if (talk) {
      const v = (talk.quiet ? -44 : -33) + gauss(r) * 5 - (r() < 0.3 ? 12 : 0);
      db = 10 * Math.log10(10 ** (v / 10) + 10 ** (base / 10));
    }
    log.add(t + gauss(r) * 0.02, db);
  }
  return log;
}

test("finds how late or early the subtitles are after a few minutes", () => {
  let matched = 0;
  for (let seed = 1; seed <= 60; seed += 1) {
    const r = rng(seed * 7919);
    const cues = makeCues(r);
    const delay = (r() - 0.5) * 20;
    const log = makeHeard(r, cues, delay, 60 + r() * 900, 240);
    const found = findSubtitleDelay(log.slots(), cues);
    if (!found.ok) continue;
    matched += 1;
    assert.ok(Math.abs(found.delay - delay) < 0.6, `seed ${seed}: ${found.delay} vs ${delay}`);
  }
  assert.ok(matched >= 54, `only ${matched} of 60 matched`);
});

test("never moves subtitles that belong to another film", () => {
  for (let seed = 1; seed <= 80; seed += 1) {
    const r = rng(seed * 7919);
    const log = makeHeard(r, makeCues(r), (r() - 0.5) * 20, 60 + r() * 900, 150);
    const other = makeCues(rng(seed * 31 + 5));
    assert.equal(findSubtitleDelay(log.slots(), other).ok, false, `seed ${seed}`);
  }
});

test("waits until enough has been heard", () => {
  const r = rng(5);
  const cues = makeCues(r);
  const log = makeHeard(r, cues, 2, 100, 40);
  assert.equal(findSubtitleDelay(log.slots(), cues).reason, "listening");
  assert.equal(findSubtitleDelay([], cues).ok, false);
});

test("silence or no lines: no change", () => {
  const log = createSpeechLog();
  for (let t = 0; t < 120; t += BIN_S) log.add(t, -60);
  const cues = makeCues(rng(9));
  assert.equal(findSubtitleDelay(log.slots(), cues).ok, false);
  const r = rng(3);
  const heard = makeHeard(r, makeCues(r), 0, 100, 200);
  assert.equal(findSubtitleDelay(heard.slots(), []).reason, "few-lines");
});

test("speech log keeps one level per tenth of a second", () => {
  const log = createSpeechLog();
  log.add(10.01, -30);
  log.add(10.02, -40);
  log.add(10.3, -50);
  log.add(Number.NaN, -10);
  log.add(-1, -10);
  const slots = log.slots();
  assert.equal(slots.length, 2);
  assert.equal(slots[0].db, -35);
  assert.ok(Math.abs(log.heardSeconds - 0.2) < 1e-9);
  log.clear();
  assert.equal(log.slots().length, 0);
});

test("speech band level adds up the voice frequencies only", () => {
  const freq = new Float32Array(1024).fill(-100);
  const quiet = speechBandLevel(freq, 48000, 2048);
  freq[40] = -20; // ~940 Hz, in the voice band
  const loud = speechBandLevel(freq, 48000, 2048);
  assert.ok(loud > quiet + 30);
  freq[40] = -100;
  freq[600] = -20; // ~14 kHz, outside it
  assert.ok(Math.abs(speechBandLevel(freq, 48000, 2048) - quiet) < 0.01);
});

test("delays read as earlier or later", () => {
  assert.equal(describeDelay(0), "On time");
  assert.equal(describeDelay(-0.75), "0.75 s earlier");
  assert.equal(describeDelay(1.5), "1.5 s later");
});

test("delays are kept per video and subtitle file, oldest dropped", () => {
  let map = {};
  map = rememberDelay(map, delayKey("tt1", "addon:1"), -1.25, false, 1);
  assert.deepEqual(map["tt1|addon:1"], { d: -1.25, auto: false, at: 1 });
  map = rememberDelay(map, delayKey("tt1", "addon:1"), 0, false, 2);
  assert.equal(map["tt1|addon:1"], undefined);
  for (let i = 0; i < 310; i += 1) map = rememberDelay(map, `v${i}|s`, 1, true, i + 10);
  assert.equal(Object.keys(map).length, 300);
  assert.equal(map["v0|s"], undefined);
  assert.ok(map["v309|s"]);
});
