// Tests for app/js/levelsAudio.js with a stand-in Web Audio, run with:
// node --test scripts/touch. Checks the boost's chain, that the TV's volume
// stays at full, and that silent Web Audio falls back.
import test from "node:test";
import assert from "node:assert/strict";

// --- A small stand-in for the browser -------------------------------------
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k)
};
globalThis.location = { origin: "https://app.test" };
let settableVolume = true;
const listeners = () => {
  const map = new Map();
  return {
    addEventListener: (t, f) => map.set(t, [...(map.get(t) || []), f]),
    removeEventListener: (t, f) =>
      map.set(
        t,
        (map.get(t) || []).filter((g) => g !== f)
      ),
    fire: (t) => (map.get(t) || []).forEach((f) => f())
  };
};
globalThis.document = {
  ...listeners(),
  createElement: () => {
    let v = 1;
    return {
      get volume() {
        return v;
      },
      set volume(x) {
        if (settableVolume) v = x;
      }
    };
  }
};
let audible = true; // what the stand-in "hears" through the analyser
let created = [];
class Node {
  constructor(kind) {
    this.kind = kind;
    this.out = [];
    this.gain = { value: 1 };
    created.push(this);
  }
  connect(target, output = 0, input = 0) {
    this.out.push({ target, output, input });
    return target;
  }
  disconnect() {
    this.out = [];
    this.disconnected = true;
  }
}
class Compressor extends Node {
  constructor() {
    super("compressor");
    for (const k of ["threshold", "knee", "ratio", "attack", "release"]) this[k] = { value: 0 };
  }
}
class Analyser extends Node {
  constructor() {
    super("analyser");
    this.fftSize = 2048;
  }
  getFloatTimeDomainData(a) {
    a.fill(audible ? 0.1 : 0);
  }
}
class FakeContext {
  constructor() {
    this.state = "running";
    this.destination = new Node("destination");
  }
  resume() {
    this.state = "running";
    return Promise.resolve();
  }
  suspend() {
    return Promise.resolve();
  }
  createMediaElementSource() {
    return new Node("source");
  }
  createGain() {
    return new Node("gain");
  }
  createChannelSplitter(n) {
    const node = new Node("splitter");
    node.outputs = n;
    return node;
  }
  createChannelMerger(n) {
    const node = new Node("merger");
    node.inputs = n;
    return node;
  }
  createDynamicsCompressor() {
    return new Compressor();
  }
  createAnalyser() {
    return new Analyser();
  }
}
globalThis.window = { AudioContext: FakeContext };
// Node 22 already has a navigator (without audioSession), which is enough.

const { createVolume, webAudioSilent } = await import("../../app/js/levelsAudio.js");
const { BOOST_LEVELS, SILENT_AFTER_S } = await import("../../app/js/levelsCore.js");

function fakeVideo(src) {
  return {
    ...listeners(),
    src,
    currentSrc: src,
    volume: 1,
    paused: false,
    seeking: false,
    currentTime: 0
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("the TV keeps its volume at full and adds no Web Audio without the boost", () => {
  created = [];
  const video = fakeVideo("blob:https://app.test/1");
  const volume = createVolume(video, 1);
  video.fire("playing");
  assert.equal(video.volume, 1);
  assert.equal(volume.routed(), false);
  assert.equal(created.length, 0);
  volume.destroy();
});

test("with the boost, a playing video goes through fold-down, compressor and limiter", async () => {
  created = [];
  const video = fakeVideo("blob:https://app.test/2");
  const volume = createVolume(video, 1, { boost: BOOST_LEVELS.strong });
  video.fire("playing");
  await tick();
  await tick();
  assert.equal(volume.routed(), true);
  assert.equal(volume.boosted, true);
  const kinds = created.map((n) => n.kind);
  assert.ok(kinds.includes("splitter") && kinds.includes("merger"));
  assert.equal(kinds.filter((k) => k === "compressor").length, 2);
  // The splitter's centre output (channel 2) feeds both sides of the merger.
  const splitter = created.find((n) => n.kind === "splitter");
  const centre = splitter.out.filter((c) => c.output === 2).map((c) => c.target);
  const sides = centre.flatMap((g) => g.out.map((c) => c.input)).sort();
  assert.deepEqual(sides, [0, 1]);
  // It ends at the speakers, and the video's own volume stays at full.
  assert.ok(created.some((n) => n.out.some((c) => c.target.kind === "destination")));
  assert.equal(video.volume, 1);
  volume.destroy();
  assert.ok(
    created
      .filter((n) => n.kind !== "destination" && n.kind !== "source")
      .every((n) => n.disconnected)
  );
});

test("a link from another site is never put through Web Audio (it would go silent)", async () => {
  created = [];
  const video = fakeVideo("https://other.example/movie.mp4");
  const volume = createVolume(video, 1, { boost: BOOST_LEVELS.strong });
  video.fire("playing");
  await tick();
  assert.equal(volume.routed(), false);
  volume.destroy();
});

test("silent Web Audio calls onSilent and turns routing off for the session", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  audible = false;
  created = [];
  let silentCalls = 0;
  const video = fakeVideo("blob:https://app.test/3");
  const volume = createVolume(video, 1, {
    boost: BOOST_LEVELS.strong,
    onSilent: () => silentCalls++
  });
  video.fire("playing");
  await tick();
  await tick();
  assert.equal(volume.routed(), true);
  for (let s = 1; s <= SILENT_AFTER_S + 1; s++) {
    video.currentTime = s;
    t.mock.timers.tick(1000);
  }
  assert.equal(silentCalls, 1);
  assert.equal(webAudioSilent(), true);
  // The reopened player plays without Web Audio.
  const next = fakeVideo("blob:https://app.test/4");
  const second = createVolume(next, 1, { boost: BOOST_LEVELS.strong });
  next.fire("playing");
  await tick();
  assert.equal(second.routed(), false);
  volume.destroy();
  second.destroy();
});
