// "Share your setup" links (app/js/setupShareCore.js): the code after
// "#setup=" round-trips, and anything unexpected in a link is dropped.
import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_ADDONS,
  carriesLogin,
  cleanSetup,
  decodeSetup,
  encodeSetup,
  hostOf,
  isSharedPref,
  keyLabel
} from "../../app/js/setupShareCore.js";

const TORRENTIO = "https://torrentio.strem.fun/providers=yts|realdebrid=ABCDEF123456/manifest.json";
const COMET = "https://comet.elfhosted.com/eyJpbmRleGVycyI6WyJ0b3JyZW50aW8iXX0/manifest.json";
const CINEMETA = "https://v3-cinemeta.strem.io/manifest.json";
const SUBS = "https://opensubtitles-v3.strem.io/manifest.json";

const sample = () => ({
  v: 1,
  from: "Kai",
  addons: [CINEMETA, TORRENTIO, COMET, SUBS],
  disabled: [SUBS],
  prefs: { theme: "Gold", "pb.autoNext": true, "subs.size": 110, "tmdb.key": "abc123" }
});

test("a setup comes back the same after encoding (compressed)", async () => {
  const code = await encodeSetup(sample());
  assert.match(code, /^z[A-Za-z0-9_-]+$/);
  assert.deepEqual(await decodeSetup(code), sample());
});

test("a setup comes back the same without CompressionStream (plain)", async () => {
  const saved = globalThis.CompressionStream;
  globalThis.CompressionStream = undefined;
  try {
    const code = await encodeSetup(sample());
    assert.match(code, /^j[A-Za-z0-9_-]+$/);
    assert.deepEqual(await decodeSetup(code), sample());
  } finally {
    globalThis.CompressionStream = saved;
  }
});

test("unicode names survive the link", async () => {
  const setup = { ...sample(), from: "Jamie 🎬 Ünïcode" };
  assert.equal((await decodeSetup(await encodeSetup(setup))).from, "Jamie 🎬 Ünïcode");
});

test("a broken or unknown code is refused, not thrown", async () => {
  assert.equal(await decodeSetup(""), null);
  assert.equal(await decodeSetup("x123"), null);
  assert.equal(await decodeSetup("z!!!!"), null);
  assert.equal(await decodeSetup("zAAAA"), null);
  assert.equal(await decodeSetup(`j${btoa("not json")}`), null);
});

test("only version 1 with at least one add-on is accepted", () => {
  assert.equal(cleanSetup(null), null);
  assert.equal(cleanSetup("text"), null);
  assert.equal(cleanSetup({ ...sample(), v: 2 }), null);
  assert.equal(cleanSetup({ ...sample(), v: "1" }), null);
  assert.equal(cleanSetup({ ...sample(), addons: [] }), null);
  assert.equal(cleanSetup({ ...sample(), addons: "https://a.example/manifest.json" }), null);
  assert.equal(cleanSetup({ v: 1, addons: ["javascript:alert(1)"] }), null);
});

test("bad and non-web add-on links are dropped", () => {
  const out = cleanSetup({
    v: 1,
    addons: [
      CINEMETA,
      "javascript:alert(1)",
      "file:///etc/passwd",
      "stremio://foo/manifest.json",
      "https://has space.example/manifest.json",
      `https://long.example/${"a".repeat(2100)}/manifest.json`,
      42,
      null,
      CINEMETA,
      "http://plain.example/manifest.json"
    ]
  });
  assert.deepEqual(out.addons, [CINEMETA, "http://plain.example/manifest.json"]);
});

test("disabled only keeps add-ons that are in the list", () => {
  const out = cleanSetup({ v: 1, addons: [CINEMETA], disabled: [CINEMETA, SUBS, CINEMETA, 7] });
  assert.deepEqual(out.disabled, [CINEMETA]);
});

test("at most 60 add-ons are taken", () => {
  const addons = Array.from({ length: 80 }, (_, i) => `https://a${i}.example/manifest.json`);
  const out = cleanSetup({ v: 1, addons });
  assert.equal(MAX_ADDONS, 60);
  assert.equal(out.addons.length, 60);
  assert.equal(out.addons[59], "https://a59.example/manifest.json");
});

test("device, TV and personal settings are dropped", () => {
  const out = cleanSetup({
    v: 1,
    addons: [CINEMETA],
    prefs: {
      theme: "Gold",
      "tv.mode": "on",
      "device.streamRes": "4k",
      "notif.push": true,
      "search.recent": "x",
      "nuvio.upload": false,
      "bad key!": 1,
      [`a${"b".repeat(70)}`]: 1
    }
  });
  assert.deepEqual(out.prefs, { theme: "Gold" });
});

test("only plain setting values are kept", () => {
  const out = cleanSetup({
    v: 1,
    addons: [CINEMETA],
    prefs: {
      theme: "Gold",
      "subs.size": 110,
      "pb.autoNext": false,
      "home.hiddenCatalogs": ["a"],
      "poster.width": { x: 1 },
      "cw.style": null,
      "subs.offset": Number.NaN,
      "poster.customUrl": "x".repeat(2001),
      "ai.url": "y".repeat(2000)
    }
  });
  assert.deepEqual(out.prefs, {
    theme: "Gold",
    "subs.size": 110,
    "pb.autoNext": false,
    "ai.url": "y".repeat(2000)
  });
});

test("prefs given as a list are ignored", () => {
  assert.deepEqual(cleanSetup({ v: 1, addons: [CINEMETA], prefs: ["theme"] }).prefs, {});
});

test("the sender's name is trimmed to 30 characters", () => {
  assert.equal(
    cleanSetup({ v: 1, addons: [CINEMETA], from: `  ${"k".repeat(40)} ` }).from.length,
    30
  );
  assert.equal(cleanSetup({ v: 1, addons: [CINEMETA], from: 5 }).from, "");
});

test("add-on links with logins in them are spotted", () => {
  assert.equal(carriesLogin(TORRENTIO), true);
  assert.equal(carriesLogin(COMET), true);
  assert.equal(carriesLogin(CINEMETA), false);
  assert.equal(carriesLogin(SUBS), false);
  assert.equal(carriesLogin("not a link"), false);
});

test("hosts and key names read well", () => {
  assert.equal(hostOf("https://www.example.com/manifest.json"), "example.com");
  assert.equal(hostOf("nope"), "nope");
  assert.equal(keyLabel("tmdb.key"), "TMDB");
  assert.equal(keyLabel("mdb.key"), "MDBList");
  assert.equal(isSharedPref("theme"), true);
  assert.equal(isSharedPref("tv.mode"), false);
});

// Opening the app with a setup link: the code is kept for later and taken
// out of the address at once (app/js/setupShare.js, run with small stand-ins
// for the browser).
test("a #setup= link is kept and taken out of the address as the app opens", async () => {
  const saved = {};
  const calls = [];
  globalThis.localStorage = {
    getItem: (k) => (k in saved ? saved[k] : null),
    setItem: (k, v) => {
      saved[k] = String(v);
    },
    removeItem: (k) => {
      delete saved[k];
    }
  };
  globalThis.window = new EventTarget();
  globalThis.document = {
    documentElement: { style: { setProperty() {} }, classList: { toggle() {} } },
    querySelector: () => null
  };
  const code = await encodeSetup(sample());
  globalThis.location = { hash: `#setup=${code}`, pathname: "/app/", search: "" };
  globalThis.history = {
    state: null,
    replaceState: (state, title, url) => {
      calls.push(url);
      globalThis.location.hash = "";
    }
  };
  await import("../../app/js/setupShare.js");
  assert.equal(saved["nuvioTouch.pendingSetup"], code);
  assert.deepEqual(calls, ["/app/"]);
});

// Chat apps can add a full stop or tracking bits after a link: the code is
// still picked up, and a link with no code left is kept so the app can say it
// couldn't be read (instead of doing nothing).
test("a #setup= link with something stuck on the end still works", async () => {
  const saved = {};
  globalThis.localStorage = {
    getItem: (k) => (k in saved ? saved[k] : null),
    setItem: (k, v) => {
      saved[k] = String(v);
    },
    removeItem: (k) => {
      delete saved[k];
    }
  };
  const code = await encodeSetup(sample());
  globalThis.location = { hash: `#setup=${code}.`, pathname: "/app/", search: "" };
  globalThis.history = {
    state: null,
    replaceState: () => {
      globalThis.location.hash = "";
    }
  };
  await import("../../app/js/setupShare.js?trailing");
  assert.equal(saved["nuvioTouch.pendingSetup"], code);

  globalThis.location = { hash: "#setup=", pathname: "/app/", search: "" };
  await import("../../app/js/setupShare.js?empty");
  assert.equal(saved["nuvioTouch.pendingSetup"], "-");
  assert.equal(await decodeSetup("-"), null);
});
