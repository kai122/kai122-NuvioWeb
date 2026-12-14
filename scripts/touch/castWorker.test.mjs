// Tests for Play on TV in relay/sync-worker.js: cleaning what the iPad sends,
// the room logic (send, poll, expiry, one take per TV), the CastRoom Durable
// Object and the /cast routes (with stand-ins for the Nuvio sign-in check and
// the Durable Object binding).
import test from "node:test";
import assert from "node:assert/strict";
import worker, {
  cleanCast,
  castSend,
  castPoll,
  tvSeenWithin,
  CastRoom
} from "../../relay/sync-worker.js";

const APP = "https://kai122.github.io";
const ipad = "nuvio-touch-ipad000000000000";
const tv = "nuvio-touch-tv00000000000000";
const tv2 = "nuvio-touch-tv2222222222222";
const secretUrl = "https://debrid.example/dl/SECRETKEY123/movie.mkv";
const t0 = Date.parse("2026-12-14T19:00:00Z");

function sendBody(extra = {}) {
  return {
    profile: 1,
    device: ipad,
    name: "iPad",
    startAt: 125.5,
    playback: {
      url: secretUrl,
      name: "Show One",
      type: "series",
      id: "tt1",
      videoId: "tt1:1:2",
      season: 1,
      episode: 2,
      poster: "https://img.example/1.jpg",
      streamTitle: "1080p",
      addonName: "Torrentio",
      bingeGroup: "tio-1080",
      filename: "show.mkv"
    },
    ...extra
  };
}

// --- cleanCast ---------------------------------------------------------------------

test("cleanCast keeps the known playback fields and drops the rest", () => {
  const { item, error } = cleanCast(
    sendBody({
      extra: "x",
      playback: { ...sendBody().playback, secret: "nope", headers: { a: 1 } }
    })
  );
  assert.equal(error, undefined);
  assert.deepEqual(item, {
    profile: 1,
    device: ipad,
    name: "iPad",
    startAt: 125.5,
    playback: sendBody().playback
  });
});

test("cleanCast refuses a javascript: link, a missing playback and bad ids", () => {
  const js = cleanCast(sendBody({ playback: { url: "javascript:alert(1)" } }));
  assert.equal(js.error, "Nothing to play.");
  assert.equal(cleanCast(sendBody({ playback: undefined })).error, "Nothing to play.");
  assert.equal(cleanCast(sendBody({ playback: { name: "x" } })).error, "Nothing to play.");
  const long = cleanCast(sendBody({ playback: { url: "https://a/" + "x".repeat(4000) } }));
  assert.equal(long.error, "Nothing to play.");
  assert.ok(cleanCast(sendBody({ profile: 0 })).error);
  assert.ok(cleanCast(sendBody({ device: "x" })).error);
  assert.ok(cleanCast(null).error);
});

test("cleanCast trims and limits the smaller fields", () => {
  const { item } = cleanCast(
    sendBody({
      name: "n".repeat(80),
      startAt: -5,
      playback: {
        url: "http://local.example/a.m3u8",
        poster: "http://img.example/1.jpg",
        season: 1.5,
        episode: 20000,
        name: "x".repeat(500)
      }
    })
  );
  assert.equal(item.name.length, 40);
  assert.equal(item.startAt, 0);
  assert.equal(item.playback.url, "http://local.example/a.m3u8");
  assert.equal(item.playback.poster, undefined);
  assert.equal(item.playback.season, undefined);
  assert.equal(item.playback.episode, undefined);
  assert.equal(item.playback.name.length, 200);
  assert.equal(cleanCast(sendBody({ startAt: 999999 })).item.startAt, 86400);
});

// --- Room logic -----------------------------------------------------------------------

const item = () => cleanCast(sendBody()).item;

test("a TV gets the item once; another TV still gets it", () => {
  let room = castSend(null, item(), t0);
  assert.equal(room.items.length, 1);
  assert.match(room.items[0].id, new RegExp(`^${t0}-`));
  let r = castPoll(room, { device: tv, profile: 1, name: "TV" }, t0 + 3000);
  assert.equal(r.item.playback.url, secretUrl);
  assert.equal(r.item.startAt, 125.5);
  room = r.room;
  r = castPoll(room, { device: tv, profile: 1, name: "TV" }, t0 + 6000);
  assert.equal(r.item, null);
  room = r.room;
  r = castPoll(room, { device: tv2, profile: 1, name: "TV 2" }, t0 + 6000);
  assert.equal(r.item.playback.url, secretUrl);
});

test("old items, the sender's own poll and other profiles get nothing", () => {
  const room = castSend(null, item(), t0);
  assert.equal(castPoll(room, { device: tv, profile: 1 }, t0 + 121000).item, null);
  assert.equal(castPoll(room, { device: ipad, profile: 1 }, t0 + 1000).item, null);
  assert.equal(castPoll(room, { device: tv, profile: 2 }, t0 + 1000).item, null);
});

test("the newest item wins and the room keeps at most 5 recent items", () => {
  let room = null;
  for (let i = 0; i < 7; i += 1) {
    const it = item();
    it.playback = { ...it.playback, name: `Item ${i}` };
    room = castSend(room, it, t0 + i * 1000);
  }
  assert.equal(room.items.length, 5);
  assert.equal(castPoll(room, { device: tv, profile: 1 }, t0 + 7000).item.playback.name, "Item 6");
  room = castSend(room, item(), t0 + 200000);
  assert.equal(room.items.length, 1);
});

test("tvSeenWithin is true right after a poll and false 16 s later", () => {
  let room = castSend(null, item(), t0);
  assert.equal(tvSeenWithin(room, t0), false);
  room = castPoll(room, { device: tv, profile: 1, name: "TV" }, t0).room;
  assert.deepEqual(room.tvs[tv], { at: t0, name: "TV", profile: 1 });
  assert.equal(tvSeenWithin(room, t0 + 1000), true);
  assert.equal(tvSeenWithin(room, t0 + 16000), false);
});

test("a TV that takes the newest item never gets an older one after it", () => {
  let room = null;
  for (const name of ["A", "B"]) {
    const it = item();
    it.playback = { ...it.playback, name };
    room = castSend(room, it, t0 + (name === "A" ? 0 : 1000));
  }
  let r = castPoll(room, { device: tv, profile: 1, name: "TV" }, t0 + 2000);
  assert.equal(r.item.playback.name, "B");
  r = castPoll(r.room, { device: tv, profile: 1, name: "TV" }, t0 + 5000);
  assert.equal(r.item, null);
  // Another TV still gets the newest one.
  r = castPoll(r.room, { device: tv2, profile: 1, name: "TV 2" }, t0 + 5000);
  assert.equal(r.item.playback.name, "B");
});

test("taking an item leaves older items for other profiles alone", () => {
  let room = castSend(null, { ...item(), profile: 2 }, t0);
  room = castSend(room, item(), t0 + 1000);
  let r = castPoll(room, { device: tv, profile: 1, name: "TV" }, t0 + 2000);
  assert.equal(r.item.profile, 1);
  r = castPoll(r.room, { device: tv, profile: 2, name: "TV" }, t0 + 3000);
  assert.equal(r.item.profile, 2);
});

test("tvSeenWithin counts only TVs on the sender's profile", () => {
  const room = castPoll(null, { device: tv, profile: 2, name: "TV" }, t0).room;
  assert.equal(tvSeenWithin(room, t0 + 1000, 1), false);
  assert.equal(tvSeenWithin(room, t0 + 1000, 2), true);
  // A TV that switches profile counts for the new one only.
  const moved = castPoll(room, { device: tv, profile: 1, name: "TV" }, t0 + 2000).room;
  assert.equal(tvSeenWithin(moved, t0 + 3000, 1), true);
  assert.equal(tvSeenWithin(moved, t0 + 3000, 2), false);
});

test("the room remembers at most 8 TVs, newest first", () => {
  let room = null;
  for (let i = 0; i < 10; i += 1)
    room = castPoll(room, { device: `nuvio-tv-${i}0000000`, profile: 1 }, t0 + i).room;
  const ids = Object.keys(room.tvs);
  assert.equal(ids.length, 8);
  assert.ok(!ids.includes("nuvio-tv-00000000"));
  assert.ok(ids.includes("nuvio-tv-90000000"));
});

// --- CastRoom and the routes ---------------------------------------------------------

function memoryStorage() {
  const data = new Map();
  let writes = 0;
  return {
    data,
    get writes() {
      return writes;
    },
    alarm: null,
    async get(k) {
      return data.has(k) ? structuredClone(data.get(k)) : undefined;
    },
    async put(k, v) {
      writes += 1;
      data.set(k, structuredClone(v));
    },
    async delete(k) {
      data.delete(k);
    },
    async setAlarm(at) {
      this.alarm = at;
    },
    async deleteAlarm() {
      this.alarm = null;
    }
  };
}

// A stand-in for the CAST binding: one CastRoom per name.
function castBinding() {
  const rooms = new Map();
  return {
    rooms,
    idFromName(name) {
      return { name };
    },
    get(id) {
      if (!rooms.has(id.name)) rooms.set(id.name, new CastRoom({ storage: memoryStorage() }, {}));
      const room = rooms.get(id.name);
      return { fetch: (input, init) => room.fetch(new Request(input, init)) };
    }
  };
}

const realFetch = globalThis.fetch;
function fakeAuth() {
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /\/auth\/v1\/user$/);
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
function req(path, body, { token = "good-1", origin = APP, method = "POST" } = {}) {
  ip += 1;
  return new Request(`https://nuvio-sync.example.workers.dev${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(origin ? { Origin: origin } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "CF-Connecting-IP": `10.2.0.${ip}`
    },
    body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined
  });
}

test("cast routes refuse other sites, made-up sign-ins and bad bodies", async () => {
  const env = { CAST: castBinding() };
  fakeAuth();
  const poll = { profile: 1, device: tv };
  assert.equal(
    (await worker.fetch(req("/cast/poll", poll, { origin: "https://evil.example" }), env)).status,
    403
  );
  assert.equal((await worker.fetch(req("/cast/poll", poll, { method: "GET" }), env)).status, 404);
  assert.equal((await worker.fetch(req("/cast/poll", poll, { token: "" }), env)).status, 401);
  assert.equal(
    (await worker.fetch(req("/cast/poll", poll, { token: "made-up" }), env)).status,
    401
  );

  const broken = `{"profile":1,"device":"${ipad}","playback":{"url":"${secretUrl}"`;
  let res = await worker.fetch(req("/cast/send", broken), env);
  assert.equal(res.status, 400);
  let text = await res.text();
  assert.ok(!text.includes("SECRETKEY123"), text);

  res = await worker.fetch(req("/cast/send", sendBody({ profile: 99 })), env);
  assert.equal(res.status, 400);
  text = await res.text();
  assert.ok(!text.includes("SECRETKEY123"), text);
  assert.equal(env.CAST.rooms.size, 0);
});

test("the iPad sends, the TV on the same account gets it once", async () => {
  const env = { CAST: castBinding() };
  fakeAuth();
  let res = await worker.fetch(req("/cast/send", sendBody()), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, tv: false });

  // Another account's TV sees nothing.
  res = await worker.fetch(
    req("/cast/poll", { profile: 1, device: tv, name: "TV" }, { token: "good-2" }),
    env
  );
  assert.deepEqual(await res.json(), { item: null });

  res = await worker.fetch(req("/cast/poll", { profile: 1, device: tv, name: "TV" }), env);
  assert.equal(res.status, 200);
  const got = await res.json();
  assert.equal(got.item.playback.url, secretUrl);
  assert.equal(got.item.startAt, 125.5);
  assert.ok(got.item.id);
  assert.deepEqual(Object.keys(got.item).sort(), ["id", "playback", "startAt"]);

  res = await worker.fetch(req("/cast/poll", { profile: 1, device: tv, name: "TV" }), env);
  assert.deepEqual(await res.json(), { item: null });

  // The TV polled just now, so the next send says a TV is open.
  res = await worker.fetch(req("/cast/send", sendBody()), env);
  assert.deepEqual(await res.json(), { ok: true, tv: true });
  // A send for another profile doesn't count that TV.
  res = await worker.fetch(req("/cast/send", sendBody({ profile: 2 })), env);
  assert.deepEqual(await res.json(), { ok: true, tv: false });
});

test("CastRoom keeps the room in storage and doesn't write on every quiet poll", async () => {
  const storage = memoryStorage();
  const room = new CastRoom({ storage }, {});
  const call = (path, body) =>
    room.fetch(new Request(`https://cast${path}`, { method: "POST", body: JSON.stringify(body) }));
  let res = await call("/send", { item: item() });
  assert.equal((await res.json()).tv, false);
  assert.equal(storage.data.get("room").items.length, 1);
  assert.ok(storage.alarm > 0);
  const writes = storage.writes;
  for (let i = 0; i < 3; i += 1) await call("/poll", { device: tv, profile: 2, name: "TV" });
  assert.ok(storage.writes - writes <= 1, `wrote ${storage.writes - writes} times`);
  res = await call("/nope", {});
  assert.equal(res.status, 404);
});

test("CastRoom's alarm clears expired items", async () => {
  const storage = memoryStorage();
  const room = new CastRoom({ storage }, {});
  await room.fetch(
    new Request("https://cast/send", { method: "POST", body: JSON.stringify({ item: item() }) })
  );
  const realNow = Date.now;
  Date.now = () => realNow() + 125000;
  try {
    await room.alarm();
  } finally {
    Date.now = realNow;
  }
  assert.equal(storage.data.get("room").items.length, 0);
});

test("CastRoom's alarm follows the oldest item and ends with the last one", async () => {
  const storage = memoryStorage();
  const room = new CastRoom({ storage }, {});
  const realNow = Date.now;
  const t0 = realNow();
  let now = t0;
  Date.now = () => now;
  const send = () =>
    room.fetch(
      new Request("https://cast/send", { method: "POST", body: JSON.stringify({ item: item() }) })
    );
  try {
    await send();
    const first = storage.data.get("room").items[0].at;
    assert.equal(storage.alarm, first + 121000);
    now = t0 + 100000;
    await send();
    const second = storage.data.get("room").items[1].at;
    // The second send keeps the alarm on the first item, not 121 s after itself.
    assert.equal(storage.alarm, first + 121000);

    now = storage.alarm;
    await room.alarm();
    let items = storage.data.get("room").items;
    assert.equal(items.length, 1);
    assert.equal(items[0].at, second);
    assert.equal(storage.alarm, second + 121000);

    now = storage.alarm;
    await room.alarm();
    items = storage.data.get("room").items;
    assert.equal(items.length, 0);
    assert.equal(storage.alarm, null);
  } finally {
    Date.now = realNow;
  }
});

test("CastRoom keeps its memory as it was when the write fails", async () => {
  const storage = memoryStorage();
  const room = new CastRoom({ storage }, {});
  const call = (path, body) =>
    room.fetch(new Request(`https://cast${path}`, { method: "POST", body: JSON.stringify(body) }));
  await call("/send", { item: item() });
  const put = storage.put;
  storage.put = async () => {
    throw new Error("storage down");
  };
  await assert.rejects(call("/poll", { device: tv, profile: 1, name: "TV" }));
  storage.put = put;
  // The failed take wasn't kept, so the TV still gets the item.
  const res = await call("/poll", { device: tv, profile: 1, name: "TV" });
  assert.notEqual((await res.json()).item, null);
});
