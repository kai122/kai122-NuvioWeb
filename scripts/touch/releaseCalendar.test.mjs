// The release calendar's data (app/js/releaseCalendar.js): which shows it
// follows, the add-on lookups, and what it keeps on the device.
import test from "node:test";
import assert from "node:assert/strict";

function fakeStorage() {
  const data = {};
  const methods = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
    setItem: (k, v) => {
      data[k] = String(v);
    },
    removeItem: (k) => {
      delete data[k];
    }
  };
  for (const [name, fn] of Object.entries(methods))
    Object.defineProperty(data, name, { value: fn, enumerable: false });
  return data;
}

globalThis.localStorage = fakeStorage();
globalThis.sessionStorage = fakeStorage();
globalThis.window = new EventTarget();
globalThis.document = {
  documentElement: { style: { setProperty() {} }, classList: { toggle() {} } },
  querySelector: () => null
};
globalThis.CustomEvent ??= class extends Event {
  constructor(type, init = {}) {
    super(type);
    this.detail = init.detail;
  }
};

const DAY = 86400000;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const asked = [];
const metas = {
  tt1: {
    id: "tt1",
    type: "series",
    name: "Saved Show",
    poster: "https://img/1.jpg",
    videos: [
      { id: "tt1:1:1", season: 1, episode: 1, released: iso(now - 7 * DAY), title: "Pilot" },
      { id: "tt1:1:2", season: 1, episode: 2, released: iso(now + 3 * DAY), title: "Next" }
    ]
  },
  tt2: {
    id: "tt2",
    type: "series",
    name: "Watching Show",
    videos: [{ id: "tt2:2:5", season: 2, episode: 5, released: iso(now + 1 * DAY) }]
  }
};
globalThis.fetch = async (url) => {
  asked.push(String(url));
  if (String(url).endsWith("manifest.json"))
    return new Response(
      JSON.stringify({
        id: "test",
        resources: ["meta"],
        types: ["series", "movie"],
        idPrefixes: ["tt"]
      })
    );
  const id = decodeURIComponent(String(url).match(/series\/([^/]+)\.json$/)?.[1] || "");
  return new Response(JSON.stringify(metas[id] ? { meta: metas[id] } : {}));
};

const { store } = await import("../../app/js/store.js");
const { calendarShows, calendarEntries, refreshCalendar } =
  await import("../../app/js/releaseCalendar.js");

store.activeProfileId = "p1";
localStorage.setItem("nuvioTouch.addons.p1", JSON.stringify(["https://addon.test/manifest.json"]));
localStorage.setItem(
  "nuvioTouch.library.p1",
  JSON.stringify([
    { id: "tt1", type: "series", name: "Saved Show" },
    { id: "tt9", type: "movie", name: "A Film" }
  ])
);
localStorage.setItem(
  "nuvioTouch.progress.p1",
  JSON.stringify({
    "tt2:2:4": {
      videoId: "tt2:2:4",
      metaId: "tt2",
      type: "series",
      season: 2,
      episode: 4,
      name: "Watching Show",
      time: 100,
      duration: 1000,
      updatedAt: now
    }
  })
);

test("follows Library series and shows being watched, not films", () => {
  assert.deepEqual(
    calendarShows().map((s) => s.id),
    ["tt1", "tt2"]
  );
});

test("looks the shows up, saves their dated episodes and announces it", async () => {
  let announced = 0;
  window.addEventListener("nuvio:calendar", () => (announced += 1));
  const list = await refreshCalendar();
  assert.deepEqual(
    list.map((e) => e.id),
    ["tt1:1:1", "tt2:2:5", "tt1:1:2"]
  );
  assert.equal(list[0].show.name, "Saved Show");
  assert.equal(list[0].show.poster, "https://img/1.jpg");
  assert.ok(announced >= 1);
  const saved = JSON.parse(localStorage.getItem("nuvioTouch.releaseCalendar.p1"));
  assert.ok(saved.tt1.checkedAt > 0);
  assert.equal(saved.tt1.eps.length, 2);
});

test("doesn't ask again within a few hours, and works from what's saved", async () => {
  const before = asked.length;
  await refreshCalendar();
  assert.equal(asked.length, before);
  assert.equal(calendarEntries().length, 3);
});

test("forgets a show taken out of the Library", async () => {
  localStorage.setItem("nuvioTouch.library.p1", JSON.stringify([]));
  await refreshCalendar();
  const saved = JSON.parse(localStorage.getItem("nuvioTouch.releaseCalendar.p1"));
  assert.equal(saved.tt1, undefined);
  assert.deepEqual(
    calendarEntries().map((e) => e.id),
    ["tt2:2:5"]
  );
});
