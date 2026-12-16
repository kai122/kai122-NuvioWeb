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
// A request that never answers (until the app gives up on it).
const hang = (signal) =>
  new Promise((_, reject) =>
    signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))
  );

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

const { fetchMeta, fetchStreams } = await import("../../app/js/addons.js");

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

test("a stream add-on that stays down doesn't make every later call wait for it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  useAddons(["ok.example", "stuck.example"]);
  answer = (url, signal) => {
    if (url.startsWith("https://stuck.example/")) return hang(signal);
    if (url.endsWith("/manifest.json")) return json(streamAddon("ok"));
    return json({ streams: [{ url: "https://ok.example/v.mp4" }] });
  };
  // First load: waits for the stuck manifest to time out.
  let groups = null;
  streamsFor("movie", "tt110").then((g) => (groups = g));
  await settle();
  t.mock.timers.tick(15000);
  await settle();
  assert.equal(groups.length, 1);

  // Next call: the stuck one is tried again, but this call waits only 3 s.
  asked = [];
  groups = null;
  streamsFor("movie", "tt111").then((g) => (groups = g));
  await settle();
  assert.equal(groups, null);
  t.mock.timers.tick(3000);
  await settle();
  assert.equal(groups.length, 1);
  assert.deepEqual(
    asked.filter((url) => url.endsWith("/manifest.json")),
    ["https://stuck.example/manifest.json"]
  );

  // A call while that try is still running doesn't start another one.
  asked = [];
  groups = null;
  streamsFor("movie", "tt112").then((g) => (groups = g));
  await settle();
  t.mock.timers.tick(3000);
  await settle();
  assert.equal(groups.length, 1);
  assert.equal(asked.filter((url) => url.endsWith("/manifest.json")).length, 0);

  // Once the try has failed, the next calls don't wait at all for a while.
  t.mock.timers.tick(15000);
  await settle();
  asked = [];
  groups = null;
  streamsFor("movie", "tt113").then((g) => (groups = g));
  await settle();
  assert.equal(groups.length, 1);
  assert.equal(asked.filter((url) => url.endsWith("/manifest.json")).length, 0);
});

test("an empty stream answer isn't kept, so the add-on is asked again", async () => {
  useAddons(["empty.example"]);
  answer = (url) => {
    if (url.endsWith("/manifest.json")) return json(streamAddon("empty"));
    return json({ streams: [] });
  };
  asked = [];
  await streamsFor("movie", "tt203");
  await streamsFor("movie", "tt203");
  assert.equal(streamRequests("tt203"), 2);
});

// --- fetchMeta: every meta add-on asked at once ---------------------------------

function metaAddon(id) {
  return { id: `test.${id}`, name: id, resources: ["meta"], types: ["movie"], idPrefixes: ["tt"] };
}

// Lets the fake requests and the app's awaits run (timers are mocked here).
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

// Starts fetchMeta and says whether, and with what, it has finished.
function watchMeta(type, id) {
  const state = { done: false, meta: undefined };
  fetchMeta(type, id).then((meta) => Object.assign(state, { done: true, meta }));
  return state;
}

function metaServer(hosts) {
  answer = (url, signal) => {
    const host = new URL(url).hostname;
    if (url.endsWith("/manifest.json")) return json(metaAddon(host));
    return hosts[host](signal);
  };
}

test("a meta add-on that never answers doesn't hold up the next one for 15 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  useAddons(["stuck.example", "quick.example"]);
  metaServer({
    "stuck.example": hang,
    "quick.example": () => json({ meta: { id: "tt300", name: "From quick" } })
  });
  const state = watchMeta("movie", "tt300");
  await settle();
  t.mock.timers.tick(3000);
  await settle();
  assert.equal(state.done, true);
  assert.equal(state.meta.name, "From quick");
});

test("the first add-on in the user's order wins when it answers in time", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  useAddons(["first.example", "second.example"]);
  metaServer({
    "first.example": () =>
      new Promise((resolve) => setTimeout(resolve, 1000)).then(() =>
        json({ meta: { id: "tt301", name: "From first" } })
      ),
    "second.example": () => json({ meta: { id: "tt301", name: "From second" } })
  });
  const state = watchMeta("movie", "tt301");
  await settle();
  assert.equal(state.done, false); // waiting for the first one
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(state.meta.name, "From first");
});

test("a quick first meta add-on is the only one asked", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  useAddons(["main.example", "spare.example"]);
  metaServer({
    "main.example": () => json({ meta: { id: "tt304", name: "From main" } }),
    "spare.example": () => json({ meta: { id: "tt304", name: "From spare" } })
  });
  asked = [];
  const state = watchMeta("movie", "tt304");
  await settle();
  assert.equal(state.meta.name, "From main");
  t.mock.timers.tick(5000);
  await settle();
  assert.ok(!asked.some((url) => url.startsWith("https://spare.example/meta/")));
});

test("a first add-on with nothing for the title lets the next one answer at once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  useAddons(["blank.example", "full.example"]);
  metaServer({
    "blank.example": () => json({}),
    "full.example": () => json({ meta: { id: "tt302", name: "From full" } })
  });
  const state = watchMeta("movie", "tt302");
  await settle();
  assert.equal(state.meta.name, "From full");
  useAddons(["blank.example"]);
  const none = watchMeta("movie", "tt303");
  await settle();
  assert.equal(none.done, true);
  assert.equal(none.meta, null);
});
