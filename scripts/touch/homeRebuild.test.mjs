// The TV syncs from the account every minute while it sits on Home. Home is
// rebuilt only when the sync changed what this profile has, so the focus
// ring and the hero don't reset every minute for nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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

const { store } = await import("../../app/js/store.js");

test("profileFingerprint changes when the profile's data changes, and only then", () => {
  localStorage.setItem("nuvioTouch.progress.p1", '{"a":1}');
  localStorage.setItem("nuvioTouch.library.p1", "[]");
  localStorage.setItem("nuvioTouch.progress.p11", '{"b":1}');
  const before = store.profileFingerprint("p1");
  // Another profile, the sync's own bookkeeping and the account's last sync time.
  localStorage.setItem("nuvioTouch.progress.p11", '{"b":2}');
  localStorage.setItem("nuvioTouch.syncBaseline.p1", '["x"]');
  localStorage.setItem("nuvioTouch.account", '{"lastSync":2}');
  assert.equal(store.profileFingerprint("p1"), before);
  localStorage.setItem("nuvioTouch.progress.p1", '{"a":2}');
  assert.notEqual(store.profileFingerprint("p1"), before);
});

test("refreshFromAccount rebuilds Home only on a change and keeps the TV's place", () => {
  const src = readFileSync(new URL("../../app/js/main.js", import.meta.url), "utf8");
  const fn = src.slice(src.indexOf("function refreshFromAccount"), src.indexOf("const TV_SYNC_MS"));
  assert.match(fn, /profileFingerprint\(\)/);
  assert.match(fn, /nuvio:home-rebuild/);
  assert.ok(fn.indexOf("nuvio:home-rebuild") < fn.indexOf("show(parseRoute()"));
});
