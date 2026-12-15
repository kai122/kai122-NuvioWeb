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

const { allPrefs, importPrefs, pref, setPref } = await import("../../app/js/prefs.js");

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
