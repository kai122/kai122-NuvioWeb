// The TV's end of an episode and fast seeking with the remote.
import test from "node:test";
import assert from "node:assert/strict";
import { scrubStep, scrubTarget, nextPromptAt, playerArrow } from "../../app/js/tvCore.js";

test("scrubStep: taps move 10 s; holding speeds up to 30 s, then 1 min", () => {
  assert.equal(scrubStep(0), 10);
  assert.equal(scrubStep(900), 10);
  assert.equal(scrubStep(1000), 30);
  assert.equal(scrubStep(2500), 60);
  assert.equal(scrubStep(60000), 60);
});

test("scrubTarget stays inside the video, short of the very end", () => {
  assert.equal(scrubTarget(100, -1, 0, 2700), 90);
  assert.equal(scrubTarget(5, -1, 0, 2700), 0);
  assert.equal(scrubTarget(2695, 1, 1500, 2700), 2698);
  assert.equal(scrubTarget(100, 1, 0, NaN), 100);
});

test("nextPromptAt on the TV: at real end credits, else the last 20 s", () => {
  const d = 2700;
  assert.equal(nextPromptAt({ duration: d, threshold: 2565, creditsStart: 2600, tv: true }), 2600);
  // No credits data: not at 95%, only in the last 20 s.
  assert.equal(nextPromptAt({ duration: d, threshold: 2565, creditsStart: null, tv: true }), 2680);
  // Credits that start too early (not in the last quarter) don't count.
  assert.equal(nextPromptAt({ duration: d, threshold: 2565, creditsStart: 1200, tv: true }), 2680);
  // Credits that start in the last few seconds: the last 20 s comes first.
  assert.equal(nextPromptAt({ duration: d, threshold: 2565, creditsStart: 2698, tv: true }), 2680);
  // The iPad keeps its own setting.
  assert.equal(nextPromptAt({ duration: d, threshold: 2565, creditsStart: 2600, tv: false }), 2565);
  assert.equal(nextPromptAt({ duration: NaN, threshold: 5, tv: true }), Infinity);
});

test("playerArrow: Left and Right scrub on the progress bar", () => {
  const base = { focused: true, onSkip: false, onBar: true, panelOpen: false, errorShown: false };
  assert.equal(playerArrow({ ...base, action: "left" }), "back");
  assert.equal(playerArrow({ ...base, action: "right" }), "forward");
  assert.equal(playerArrow({ ...base, action: "up" }), "move");
});
