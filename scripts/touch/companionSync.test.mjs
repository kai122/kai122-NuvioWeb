// Tests for sharing Stats and hidden items between devices:
// relay/sync-worker.js (with stand-ins for KV and the Nuvio sign-in check),
// app/js/companionCore.js and mergeLogs in app/js/smartCore.js.
import test from "node:test";
import assert from "node:assert/strict";
import worker, {
  cleanLog,
  mergeDoc,
  checkUpload,
  cleanPrefs,
  cleanLive
} from "../../relay/sync-worker.js";
import { laterTimes, joinLists, otherLogs, newerLists } from "../../app/js/companionCore.js";
import { mergeLogs, addWatchTime, emptyLog, summarize } from "../../app/js/smartCore.js";

const APP = "https://kai122.github.io";

function kv() {
  const data = new Map();
  let writes = 0;
  return {
    data,
    get writes() {
      return writes;
    },
    async get(k) {
      return data.has(k) ? data.get(k) : null;
    },
    async put(k, v) {
      writes += 1;
      data.set(k, String(v));
    }
  };
}

// The Nuvio sign-in check: tokens "good-1" and "good-2" belong to two accounts.
const realFetch = globalThis.fetch;
let authCalls = 0;
function fakeAuth(mode = "ok") {
  authCalls = 0;
  globalThis.fetch = async (url, init) => {
    authCalls += 1;
    assert.match(String(url), /\/auth\/v1\/user$/);
    if (mode === "down") return new Response("bad gateway", { status: 503 });
    const token = (init.headers.Authorization || "").replace("Bearer ", "");
    const users = { "good-1": "11111111-aaaa", "good-2": "22222222-bbbb" };
    if (!users[token]) return new Response('{"msg":"bad jwt"}', { status: 403 });
    return new Response(JSON.stringify({ id: users[token] }), { status: 200 });
  };
}
test.after(() => {
  globalThis.fetch = realFetch;
});

let ip = 0;
function req(body, { token = "good-1", origin = APP, method = "POST" } = {}) {
  ip += 1;
  return new Request("https://nuvio-sync.example.workers.dev/sync", {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(origin ? { Origin: origin } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "CF-Connecting-IP": `10.1.0.${ip}`
    },
    body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined
  });
}

const t0 = Date.parse("2026-12-10T19:00:00");
const logA = addWatchTime(emptyLog(), {
  metaId: "tt1",
  at: t0,
  seconds: 1800,
  title: { name: "Show One", type: "series", poster: "https://img/1.jpg", genres: ["Drama"] }
});
const logB = addWatchTime(emptyLog(), {
  metaId: "tt1",
  at: t0 + 3600000,
  seconds: 1200,
  title: { name: "Show One", type: "series" }
});
const ipad = "nuvio-touch-ipad000000000000";
const phone = "nuvio-touch-phone00000000000";

test("health answers, other sites and methods are refused", async () => {
  const env = { STORE: kv() };
  assert.equal(await (await worker.fetch(new Request("https://x/health"), env)).text(), "ok");
  assert.equal((await worker.fetch(req({}, { origin: "https://evil.example" }), env)).status, 403);
  assert.equal((await worker.fetch(req({}, { origin: "" }), env)).status, 403);
  assert.equal((await worker.fetch(req(null, { method: "GET" }), env)).status, 404);
});

test("a missing or refused sign-in gets 401, an unreachable sign-in server 502", async () => {
  const env = { STORE: kv() };
  fakeAuth();
  const body = { profile: 1, device: ipad };
  assert.equal((await worker.fetch(req(body, { token: "" }), env)).status, 401);
  assert.equal((await worker.fetch(req(body, { token: "made-up" }), env)).status, 401);
  fakeAuth("down");
  assert.equal((await worker.fetch(req(body, { token: "never-seen" }), env)).status, 502);
  assert.equal(env.STORE.data.size, 0);
});

test("bad uploads are refused before anything is stored", async () => {
  const env = { STORE: kv() };
  fakeAuth();
  assert.equal((await worker.fetch(req("{oops"), env)).status, 400);
  assert.equal((await worker.fetch(req({ profile: 0, device: ipad }), env)).status, 400);
  assert.equal((await worker.fetch(req({ profile: 1, device: "x" }), env)).status, 400);
  assert.equal((await worker.fetch(req("x".repeat(700000)), env)).status, 413);
  assert.equal(env.STORE.data.size, 0);
});

test("two devices on one account see each other's watch time and hidden items", async () => {
  const env = { STORE: kv() };
  fakeAuth();
  let res = await worker.fetch(
    req({
      profile: 1,
      device: ipad,
      log: logA,
      cwHidden: { tt9: 100 },
      skip: ["tt7"],
      seen: { tt5: 50 }
    }),
    env
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), APP);
  res = await worker.fetch(
    req({
      profile: 1,
      device: phone,
      log: logB,
      cwHidden: { tt9: 50, tt8: 70 },
      skip: ["tt6"],
      seen: { tt5: 80 }
    }),
    env
  );
  const doc = await res.json();
  assert.deepEqual(Object.keys(doc.devices).sort(), [ipad, phone].sort());
  assert.deepEqual(doc.cwHidden, { tt9: 100, tt8: 70 });
  assert.deepEqual(doc.skip.sort(), ["tt6", "tt7"]);
  assert.deepEqual(doc.seen, { tt5: 80 });
  assert.equal(doc.devices[ipad].log.titles.tt1.n, "Show One");

  // On the phone: the iPad's log is "another device", and Stats add them up.
  const others = otherLogs(doc.devices, phone);
  assert.deepEqual(Object.keys(others), [ipad]);
  const combined = mergeLogs([logB, ...Object.values(others)]);
  const summary = summarize({ log: combined, now: t0 + 7200000 });
  assert.equal(summary.weekSeconds, 3000);
  assert.equal(summary.topShows[0].name, "Show One");

  // The same account's other profile, and another account, are kept apart.
  assert.equal(env.STORE.data.size, 1);
  res = await worker.fetch(req({ profile: 1, device: ipad }, { token: "good-2" }), env);
  assert.deepEqual((await res.json()).devices, {});
  res = await worker.fetch(req({ profile: 2, device: ipad }), env);
  assert.deepEqual((await res.json()).devices, {});
});

test("sending the same thing again doesn't write to storage", async () => {
  const env = { STORE: kv() };
  fakeAuth();
  const body = { profile: 1, device: ipad, log: logA, cwHidden: { tt9: 100 } };
  await worker.fetch(req(body), env);
  const writes = env.STORE.writes;
  const res = await worker.fetch(req(body), env);
  assert.equal(res.status, 200);
  assert.equal(env.STORE.writes, writes);
  // The sign-in check is remembered for a while (this token was checked by
  // an earlier test already).
  assert.equal(authCalls, 0);
});

test("cleanLog keeps the log's shape and drops anything odd", () => {
  const log = cleanLog({
    v: 1,
    days: {
      "2026-12-10": { s: 60, t: { tt1: 60, "": 5, tt2: -3 } },
      nope: { s: 10 }
    },
    hours: [1, "x", 3],
    titles: { tt1: { n: "A", p: "javascript:alert(1)", g: ["Drama", 3] } },
    extra: "dropped"
  });
  assert.deepEqual(Object.keys(log.days), ["2026-12-10"]);
  assert.deepEqual(log.days["2026-12-10"].t, { tt1: 60 });
  assert.equal(log.hours.length, 24);
  assert.equal(log.hours[1], 0);
  assert.equal(log.titles.tt1.p, "");
  assert.deepEqual(log.titles.tt1.g, ["Drama", "3"]);
  assert.equal(log.extra, undefined);
  assert.equal(cleanLog({ v: 2 }), null);
});

test("mergeDoc keeps at most 8 devices, newest first", () => {
  let doc = null;
  for (let i = 0; i < 10; i += 1) {
    const upload = checkUpload({ profile: 1, device: `device-${i}-0000`, log: logA }).upload;
    doc = mergeDoc(doc, upload, 1000 + i);
  }
  const ids = Object.keys(doc.devices);
  assert.equal(ids.length, 8);
  assert.ok(!ids.includes("device-0-0000"));
  assert.ok(ids.includes("device-9-0000"));
});

test("companion helpers join times and lists", () => {
  assert.deepEqual(laterTimes({ a: 5, b: 9 }, { a: 7, b: 1, c: 3 }), {
    value: { a: 7, b: 9, c: 3 },
    changed: true
  });
  assert.equal(laterTimes({ a: 5 }, { a: 5 }).changed, false);
  assert.deepEqual(joinLists(["a", "b"], ["b", "c", 4]), { value: ["a", "b", "c"], changed: true });
  assert.equal(joinLists(["a"], ["a"]).changed, false);
  assert.deepEqual(otherLogs({ me: { log: logA }, x: { log: null }, y: { log: logB } }, "me"), {
    y: logB
  });
});

test("mergeLogs adds days, hours and keeps the first title details", () => {
  const merged = mergeLogs([logA, logB, null, { v: 2 }]);
  const day = Object.keys(merged.days)[0];
  assert.equal(merged.days[day].s, 3000);
  assert.equal(merged.days[day].t.tt1, 3000);
  assert.equal(
    merged.hours.reduce((a, b) => a + b, 0),
    3000
  );
  assert.equal(merged.titles.tt1.p, "https://img/1.jpg");
});

test("settings and Live playlists: the latest change wins between devices", async () => {
  const env = { STORE: kv() };
  fakeAuth();
  const playlists = [{ name: "Sports", url: "https://example.com/list.m3u", guide: "" }];
  let res = await worker.fetch(
    req({
      profile: 1,
      device: ipad,
      prefs: { "subs.size": [28, 200], theme: ["Gold", 100] },
      live: { lists: playlists, at: 500 }
    }),
    env
  );
  let doc = await res.json();
  assert.deepEqual(doc.prefs["subs.size"], [28, 200]);
  assert.equal(doc.live.lists[0].url, "https://example.com/list.m3u");

  // The phone changed the theme later, and has an older subtitle size.
  res = await worker.fetch(
    req({
      profile: 1,
      device: phone,
      prefs: { "subs.size": [20, 150], theme: ["White", 300] },
      live: { lists: [], at: 400 }
    }),
    env
  );
  doc = await res.json();
  assert.deepEqual(doc.prefs["subs.size"], [28, 200]);
  assert.deepEqual(doc.prefs.theme, ["White", 300]);
  assert.equal(doc.live.lists.length, 1);

  // Removing the playlist later on the phone reaches everyone.
  res = await worker.fetch(req({ profile: 1, device: phone, live: { lists: [], at: 900 } }), env);
  doc = await res.json();
  assert.deepEqual(doc.live, { lists: [], at: 900 });

  // Nothing new: no extra write.
  const writes = env.STORE.writes;
  await worker.fetch(req({ profile: 1, device: phone, live: { lists: [], at: 900 } }), env);
  assert.equal(env.STORE.writes, writes);
});

test("odd settings and playlists are left out", () => {
  const prefs = cleanPrefs({
    "bad key!": [1, 5],
    "ok.key": [true, 5],
    "no.time": [1, 0],
    "too.big": ["x".repeat(5000), 5],
    "not.pair": 3
  });
  assert.deepEqual(prefs, { "ok.key": [true, 5] });
  const live = cleanLive({
    at: 10,
    lists: [
      { name: "A", url: "javascript:alert(1)" },
      { name: "B", url: "https://b.example/x.m3u" }
    ]
  });
  assert.deepEqual(live.lists, [{ name: "B", url: "https://b.example/x.m3u", guide: "" }]);
  assert.equal(cleanLive({ lists: [] }), null);
});

test("the app takes playlists only when the server's are newer", () => {
  const remote = { lists: [{ name: "A", url: "https://a.example/x.m3u" }], at: 50 };
  assert.equal(newerLists(60, remote), null);
  assert.deepEqual(newerLists(40, remote), {
    lists: [{ name: "A", url: "https://a.example/x.m3u", guide: "" }],
    at: 50
  });
  assert.equal(newerLists(0, null), null);
});
