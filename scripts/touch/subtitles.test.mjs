// Tests for which subtitle lines show at a moment (app/js/subtitles.js).
import test from "node:test";
import assert from "node:assert/strict";
import { activeCues, findCue } from "../../app/js/subtitles.js";

const sign = { start: 1, end: 9, text: "Sign" };
const hello = { start: 2, end: 4, text: "Hello" };
const bye = { start: 5, end: 6, text: "Bye" };
const cues = [sign, hello, bye];

test("overlapping lines all show, in start order", () => {
  assert.deepEqual(activeCues(cues, 3), [sign, hello]);
  assert.deepEqual(activeCues(cues, 5.5), [sign, bye]);
  assert.deepEqual(activeCues(cues, 7), [sign]);
});

test("nothing shows before the first line, between lines or after the last", () => {
  assert.deepEqual(activeCues(cues, 0.5), []);
  assert.deepEqual(activeCues(cues, 9.5), []);
  const gap = [hello, bye];
  assert.deepEqual(activeCues(gap, 4.5), []);
  assert.deepEqual(activeCues([], 3), []);
});

test("a line shows from its start up to its end", () => {
  assert.deepEqual(activeCues([hello], 2), [hello]);
  assert.deepEqual(activeCues([hello], 4), [hello]);
});

test("findCue still finds a single line", () => {
  assert.equal(findCue([hello, bye], 5.5), 1);
});
