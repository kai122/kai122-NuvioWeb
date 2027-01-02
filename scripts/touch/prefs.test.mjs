// prefs.js export and import (settings backups), run in Node with small
// stand-ins for the browser's localStorage, document and window.
import test from "node:test";
import assert from "node:assert/strict";

function fakeStorage() {
  const store = {};
  const methods = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
    removeItem: (k) => {
      delete store[k];
    },
    clear: () => Object.keys(store).forEach((k) => delete store[k])
  };
  for (const [name, fn] of Object.entries(methods)) {
    Object.defineProperty(store, name, { value: fn, enumerable: false });
  }
  return store;
}

globalThis.localStorage = fakeStorage();
globalThis.window = new EventTarget();
globalThis.document = {
  documentElement: { style: { setProperty() {} }, classList: { toggle() {} } },
  querySelector: () => null
};

const { allPrefs, importPrefs, pref, setPref, clearPrefs, syncedPrefs, applySyncedPrefs } =
  await import("../../app/js/prefs.js");

test("a settings backup leaves out this device's TV mode", () => {
  localStorage.clear();
  setPref("tv.mode", "on");
  setPref("theme", "Gold");
  const backup = allPrefs();
  assert.equal(backup.theme, "Gold");
  assert.equal("tv.mode" in backup, false);
});

test("importing a backup doesn't change this device's TV mode", () => {
  localStorage.clear();
  const count = importPrefs({ "tv.mode": "on", "tv.other": 1, amoled: true });
  assert.equal(count, 1);
  assert.equal(pref("tv.mode", "auto"), "auto");
  assert.equal(pref("amoled", false), true);
});

test("device. settings stay on their device and out of backups", () => {
  setPref("device.streamRes", "2160");
  assert.equal("device.streamRes" in allPrefs(), false);
  importPrefs({ "device.preferSmall": false });
  assert.equal(pref("device.preferSmall", true), true);
});

test("settings changed here go to the other devices, with when they changed", () => {
  localStorage.clear();
  setPref("subs.size", 28);
  setPref("nuvio.upload", false);
  setPref("tv.mode", "on");
  setPref("device.streamRes", "2160");
  const out = syncedPrefs();
  assert.equal(out["subs.size"][0], 28);
  assert.ok(out["subs.size"][1] > 0);
  for (const key of ["nuvio.upload", "tv.mode", "device.streamRes"])
    assert.equal(key in out, false);
  // The TV keeps its own look and player settings, but shares the languages.
  setPref("subs.lang", "eng");
  setPref("theme", "Gold");
  const tv = syncedPrefs({ tv: true });
  assert.equal("subs.size" in tv, false);
  assert.equal("theme" in tv, false);
  assert.equal(tv["subs.lang"][0], "eng");
});

test("a newer setting from another device replaces this one, an older one doesn't", () => {
  localStorage.clear();
  setPref("cw.style", "wide");
  const mine = syncedPrefs()["cw.style"][1];
  let seen = 0;
  const onPref = (event) => event.detail?.synced && (seen += 1);
  window.addEventListener("nuvio:pref", onPref);
  assert.deepEqual(applySyncedPrefs({ "cw.style": ["poster", mine - 1000] }), []);
  assert.equal(pref("cw.style"), "wide");
  assert.deepEqual(applySyncedPrefs({ "cw.style": ["poster", mine + 1000] }), ["cw.style"]);
  assert.equal(pref("cw.style"), "poster");
  assert.equal(seen, 1);
  // A reset on another device (null) goes back to the default here too.
  applySyncedPrefs({ "cw.style": [null, mine + 2000] });
  assert.equal(pref("cw.style", "default"), "default");
  // Never taken: this device's own settings.
  applySyncedPrefs({ "tv.mode": ["on", mine + 5000], "nuvio.upload": [false, mine + 5000] });
  assert.equal(pref("tv.mode", "auto"), "auto");
  assert.equal(pref("nuvio.upload", true), true);
  window.removeEventListener("nuvio:pref", onPref);
});

test("a reset is shared as going back to the default", () => {
  localStorage.clear();
  setPref("home.showHero", false);
  clearPrefs(["home."]);
  const out = syncedPrefs();
  assert.equal(out["home.showHero"][0], null);
});
