// Tests for the add-on client (app/js/addons.js), run in Node with small
// stand-ins for the browser's localStorage, window, document and fetch.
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

// Every request goes to `answer(url, signal)`; each test sets its own.
// `asked` lists the URLs requested, in order.
let answer = () => Promise.reject(new TypeError("Failed to fetch"));
let asked = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init = {}) => {
  asked.push(String(url));
  return answer(String(url), init.signal);
};
test.after(() => {
  globalThis.fetch = realFetch;
});

const json = (body) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
const offline = () => Promise.reject(new TypeError("Failed to fetch"));

function streamAddon(id) {
  return {
    id: `test.${id}`,
    name: `Add-on ${id}`,
    resources: ["stream"],
    types: ["movie", "series"],
    idPrefixes: ["tt"]
  };
}

function useAddons(bases) {
  localStorage.setItem(
    "nuvioTouch.addons",
    JSON.stringify(bases.map((base) => `https://${base}/manifest.json`))
  );
}

const { fetchStreams } = await import("../../app/js/addons.js");

async function streamsFor(type, id, options) {
  const groups = [];
  await fetchStreams(type, id, (group) => groups.push(group), options);
  return groups;
}

test("a stream add-on that was offline at launch is asked again once it's back", async () => {
  useAddons(["late.example"]);
  answer = offline;
  assert.deepEqual(await streamsFor("movie", "tt100"), []);

  answer = (url) => {
    if (url.endsWith("/manifest.json")) return json(streamAddon("late"));
    return json({ streams: [{ url: "https://cdn.example/a.mp4", title: "1080p" }] });
  };
  const groups = await streamsFor("movie", "tt100");
  assert.equal(groups.length, 1);
  assert.equal(groups[0].streams[0].url, "https://cdn.example/a.mp4");
  assert.ok(asked.some((url) => url.startsWith("https://late.example/stream/movie/tt100")));
});

test("asking again re-fetches only the manifests that failed", async () => {
  useAddons(["good.example", "down.example"]);
  answer = (url) => {
    if (url.startsWith("https://down.example/")) return offline();
    if (url.endsWith("/manifest.json")) return json(streamAddon("good"));
    return json({ streams: [] });
  };
  await streamsFor("movie", "tt101");
  asked = [];
  await streamsFor("movie", "tt102");
  const manifests = asked.filter((url) => url.endsWith("/manifest.json"));
  assert.deepEqual(manifests, ["https://down.example/manifest.json"]);
});

const streamRequests = (id) => asked.filter((url) => url.includes(`/stream/movie/${id}`)).length;

test("asking again for the same video soon reuses the answers; Refresh asks again", async () => {
  useAddons(["one.example", "two.example"]);
  answer = (url) => {
    if (url.endsWith("/manifest.json")) return json(streamAddon(new URL(url).hostname));
    return json({ streams: [{ url: `${new URL(url).origin}/v.mp4` }] });
  };
  asked = [];
  const first = await streamsFor("movie", "tt200");
  const again = await streamsFor("movie", "tt200");
  assert.equal(streamRequests("tt200"), 2); // one per add-on
  assert.equal(again.length, 2);
  assert.deepEqual(
    again.map((g) => g.streams[0].url).sort(),
    first.map((g) => g.streams[0].url).sort()
  );
  await streamsFor("movie", "tt200", { refresh: true });
  assert.equal(streamRequests("tt200"), 4);
});

test("an add-on that failed to answer is asked again next time", async () => {
  useAddons(["flaky.example"]);
  let up = false;
  answer = (url) => {
    if (url.endsWith("/manifest.json")) return json(streamAddon("flaky"));
    return up ? json({ streams: [{ url: "https://flaky.example/v.mp4" }] }) : offline();
  };
  asked = [];
  const first = await streamsFor("movie", "tt201");
  assert.ok(first[0].error);
  up = true;
  const again = await streamsFor("movie", "tt201");
  assert.equal(streamRequests("tt201"), 2);
  assert.equal(again[0].streams.length, 1);
  assert.equal(again[0].error, undefined);
});
