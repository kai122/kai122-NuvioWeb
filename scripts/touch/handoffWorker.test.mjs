// Tests for "Continue here" in relay/sync-worker.js: a playing device
// reports where it is, other devices on the account and profile see it, one
// takes over, and the first one is told to step aside.
import test from "node:test";
import assert from "node:assert/strict";
import worker, {
  cleanNow,
  nowReport,
  nowPeek,
  nowTake,
  CastRoom,
  onlyTimeMoved,
  castPrune,
  NOW_STALE_MS
} from "../../relay/sync-worker.js";

const APP = "https://kai122.github.io";
const ipad = "nuvio-touch-ipad000000000000";
const tv = "nuvio-touch-tv00000000000000";
const secretUrl = "https://debrid.example/dl/SECRETKEY123/ep.mkv";
const t0 = Date.parse("2026-12-15T21:00:00Z");

const playback = {
  url: secretUrl,
  name: "Show One",
  type: "series",
  id: "tt1",
  videoId: "tt1:1:2",
  season: 1,
  episode: 2,
  poster: "https://img.example/1.jpg"
};
const report = (extra = {}) => ({
  profile: 1,
  device: tv,
  name: "TV",
  position: 600,
  duration: 2700,
  playing: true,
  playback,
  ...extra
});

test("cleanNow keeps known fields and refuses a bad position or link", () => {
  const ok = cleanNow(report({ extra: "x" }));
  assert.equal(ok.now.position, 600);
  assert.equal(ok.now.playing, true);
  assert.equal(ok.now.playback.url, secretUrl);
  assert.equal("extra" in ok.now, false);
  assert.ok(cleanNow(report({ position: -4 })).error);
  assert.ok(cleanNow(report({ playback: { url: "javascript:x" } })).error);
  // Stopping needs no link.
  assert.equal(cleanNow({ profile: 1, device: tv, stopped: true }).now.stopped, true);
});

test("another device sees what's playing, without the link, at the live position", () => {
  const room = nowReport(null, cleanNow(report()).now, t0).room;
  assert.equal(nowPeek(room, { profile: 1, device: tv }, t0 + 1000), null); // not your own
  assert.equal(nowPeek(room, { profile: 2, device: ipad }, t0 + 1000), null); // other profile
  const seen = nowPeek(room, { profile: 1, device: ipad }, t0 + 8000);
  assert.equal(seen.name, "TV");
  assert.equal(seen.playing, true);
  assert.equal(Math.round(seen.position), 608);
  assert.equal(seen.title, "Show One");
  assert.equal(seen.season, 1);
  assert.equal(seen.episode, 2);
  assert.ok(!JSON.stringify(seen).includes("SECRETKEY123"));
});

test("a paused position doesn't move, and nothing shows once it's stale", () => {
  const room = nowReport(null, cleanNow(report({ playing: false })).now, t0).room;
  assert.equal(nowPeek(room, { profile: 1, device: ipad }, t0 + 60000).position, 600);
  assert.equal(nowPeek(room, { profile: 1, device: ipad }, t0 + NOW_STALE_MS + 1), null);
});

test("closing the player clears it; a paused device can't replace one that's playing", () => {
  let room = nowReport(null, cleanNow(report()).now, t0).room;
  room = nowReport(room, cleanNow({ profile: 1, device: tv, stopped: true }).now, t0 + 1000).room;
  assert.equal(nowPeek(room, { profile: 1, device: ipad }, t0 + 2000), null);

  room = nowReport(null, cleanNow(report({ device: ipad, name: "iPad" })).now, t0).room;
  room = nowReport(room, cleanNow(report({ playing: false })).now, t0 + 1000).room;
  assert.equal(nowPeek(room, { profile: 1, device: tv }, t0 + 2000).name, "iPad");
  // Someone else's stop doesn't clear the iPad's either.
  room = nowReport(room, cleanNow({ profile: 1, device: tv, stopped: true }).now, t0 + 3000).room;
  assert.equal(nowPeek(room, { profile: 1, device: tv }, t0 + 4000).name, "iPad");
});

test("taking over hands the link and live position over, and tells the first device once", () => {
  let room = nowReport(null, cleanNow(report()).now, t0).room;
  const taken = nowTake(room, { profile: 1, device: ipad, name: "iPad" }, t0 + 5000);
  assert.equal(taken.item.playback.url, secretUrl);
  assert.equal(Math.round(taken.item.startAt), 605);
  room = taken.room;

  const told = nowReport(room, cleanNow(report({ position: 607 })).now, t0 + 7000);
  assert.equal(told.handedTo, "iPad");
  // The TV's later reports don't take it back or repeat the message.
  const again = nowReport(told.room, cleanNow(report({ playing: false })).now, t0 + 9000);
  assert.equal(again.handedTo, undefined);
  assert.equal(nowPeek(again.room, { profile: 1, device: ipad }, t0 + 9000), null);
});

test("nothing to take: stale, your own, or another profile", () => {
  const room = nowReport(null, cleanNow(report()).now, t0).room;
  assert.equal(nowTake(room, { profile: 1, device: tv, name: "TV" }, t0).item, null);
  assert.equal(nowTake(room, { profile: 2, device: ipad, name: "iPad" }, t0).item, null);
  assert.equal(
    nowTake(room, { profile: 1, device: ipad, name: "iPad" }, t0 + NOW_STALE_MS + 1).item,
    null
  );
});

test("sessions: the note goes to the player that was handed over, and the taker claims the record", () => {
  let room = nowReport(null, cleanNow(report({ session: "tvplay1" })).now, t0).room;
  room = nowTake(room, { profile: 1, device: ipad, name: "iPad" }, t0 + 5000).room;

  // The iPad's new player claims the record with its own session.
  room = nowReport(
    room,
    cleanNow(report({ device: ipad, name: "iPad", session: "ipadplay1", position: 606 })).now,
    t0 + 8000
  ).room;
  assert.equal(nowPeek(room, { profile: 1, device: tv }, t0 + 9000).name, "iPad");

  // A fresh player on the TV isn't told to stop; only the one that was handed over is.
  const fresh = nowReport(room, cleanNow(report({ session: "tvplay2" })).now, t0 + 10000);
  assert.equal(fresh.handedTo, undefined);
  const old = nowReport(room, cleanNow(report({ session: "tvplay1" })).now, t0 + 10000);
  assert.equal(old.handedTo, "iPad");
});

test("a slow report from the old device can't take the record back right after a takeover", () => {
  let room = nowReport(null, cleanNow(report({ session: "tvplay1" })).now, t0).room;
  room = nowTake(room, { profile: 1, device: ipad, name: "iPad" }, t0 + 5000).room;
  // Another TV player (not the handed-over one) reports playing within 30 s: ignored.
  room = nowReport(room, cleanNow(report({ session: "tvplay2" })).now, t0 + 15000).room;
  assert.equal(nowPeek(room, { profile: 1, device: tv }, t0 + 16000).name, "iPad");
  // Later, playing on the TV again counts.
  room = nowReport(room, cleanNow(report({ session: "tvplay2" })).now, t0 + 40000).room;
  assert.equal(nowPeek(room, { profile: 1, device: ipad }, t0 + 41000).name, "TV");
});

test("a stop from an older player on the same device leaves the newer one's record", () => {
  let room = nowReport(null, cleanNow(report({ session: "tvplay2" })).now, t0).room;
  room = nowReport(
    room,
    cleanNow({ profile: 1, device: tv, session: "tvplay1", stopped: true }).now,
    t0 + 1000
  ).room;
  assert.equal(nowPeek(room, { profile: 1, device: ipad }, t0 + 2000).name, "TV");
  assert.equal(cleanNow(report({ session: "bad id!" })).now.session, "");
});

test("a report that arrives after its own player's stop doesn't bring the record back", () => {
  let room = nowReport(null, cleanNow(report({ session: "tvplay1" })).now, t0).room;
  room = nowReport(
    room,
    cleanNow({ profile: 1, device: tv, session: "tvplay1", stopped: true }).now,
    t0 + 1000
  ).room;
  // The report sent just before the player closed lands after the stop.
  room = nowReport(room, cleanNow(report({ session: "tvplay1" })).now, t0 + 1500).room;
  assert.equal(nowPeek(room, { profile: 1, device: ipad }, t0 + 2000), null);
  // A new player on the same device still shows.
  room = nowReport(room, cleanNow(report({ session: "tvplay2" })).now, t0 + 3000).room;
  assert.equal(nowPeek(room, { profile: 1, device: ipad }, t0 + 4000).name, "TV");
});

test("the note of a stopped player is dropped once it's stale", () => {
  let room = nowReport(null, cleanNow(report({ session: "tvplay1" })).now, t0).room;
  room = nowReport(
    room,
    cleanNow({ profile: 1, device: tv, session: "tvplay1", stopped: true }).now,
    t0 + 1000
  ).room;
  assert.equal(
    JSON.stringify(castPrune(room, t0 + 1000 + NOW_STALE_MS + 1)).includes("tvplay1"),
    false
  );
});

test("a new player on the same device replaces a record whose stop was lost", () => {
  let room = nowReport(null, cleanNow(report({ session: "tvplay1" })).now, t0).room;
  // The TV page reloaded; the new player opens paused somewhere else.
  room = nowReport(
    room,
    cleanNow(report({ session: "tvplay2", playing: false, position: 30 })).now,
    t0 + 5000
  ).room;
  const seen = nowPeek(room, { profile: 1, device: ipad }, t0 + 6000);
  assert.equal(seen.playing, false);
  assert.equal(seen.position, 30);
});

test("the 30 s hold after a takeover counts from the takeover", () => {
  let room = nowReport(null, cleanNow(report({ session: "tvplay1" })).now, t0).room;
  room = nowTake(room, { profile: 1, device: ipad, name: "iPad" }, t0 + 5000).room;
  room = nowReport(
    room,
    cleanNow(report({ device: ipad, name: "iPad", session: "ipadplay1" })).now,
    t0 + 7000
  ).room;
  room = nowReport(room, cleanNow(report({ session: "tvplay2" })).now, t0 + 20000).room;
  assert.equal(nowPeek(room, { profile: 1, device: tv }, t0 + 21000).name, "iPad");
});

test("a routine report that only moves the time is kept in memory, not written each time", () => {
  const a = nowReport(null, cleanNow(report()).now, t0).room;
  const b = nowReport(a, cleanNow(report({ position: 605 })).now, t0 + 5000).room;
  assert.equal(onlyTimeMoved(a, b, "1"), true);
  const late = nowReport(a, cleanNow(report({ position: 625 })).now, t0 + 25000).room;
  assert.equal(onlyTimeMoved(a, late, "1"), false);
  const paused = nowReport(a, cleanNow(report({ playing: false })).now, t0 + 5000).room;
  assert.equal(onlyTimeMoved(a, paused, "1"), false);
});

// --- The routes --------------------------------------------------------------------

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

test("routes: report on the TV, peek and take on the iPad, then the TV is told", async () => {
  const env = { CAST: castBinding() };
  fakeAuth();
  let res = await worker.fetch(req("/cast/now", report()), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });

  // The TV's own poll doesn't show its own playback; the iPad's peek does.
  res = await worker.fetch(req("/cast/poll", { profile: 1, device: tv, name: "TV" }), env);
  assert.deepEqual(await res.json(), { item: null });
  res = await worker.fetch(req("/cast/peek", { profile: 1, device: ipad, name: "iPad" }), env);
  let body = await res.json();
  assert.equal(body.now.name, "TV");
  assert.ok(!JSON.stringify(body).includes("SECRETKEY123"));

  // Another account sees nothing.
  res = await worker.fetch(
    req("/cast/peek", { profile: 1, device: ipad, name: "iPad" }, { token: "good-2" }),
    env
  );
  assert.deepEqual(await res.json(), { now: null });

  res = await worker.fetch(req("/cast/take", { profile: 1, device: ipad, name: "iPad" }), env);
  body = await res.json();
  assert.equal(body.item.playback.url, secretUrl);

  res = await worker.fetch(req("/cast/now", report()), env);
  assert.deepEqual(await res.json(), { ok: true, handedTo: "iPad" });

  // Now the iPad plays; the TV's poll shows it, so the TV can take it back.
  await worker.fetch(req("/cast/now", report({ device: ipad, name: "iPad", position: 640 })), env);
  res = await worker.fetch(req("/cast/poll", { profile: 1, device: tv, name: "TV" }), env);
  body = await res.json();
  assert.equal(body.item, null);
  assert.equal(body.now.name, "iPad");
});

test("bad reports are refused without echoing the link", async () => {
  const env = { CAST: castBinding() };
  fakeAuth();
  const res = await worker.fetch(req("/cast/now", report({ profile: 99 })), env);
  assert.equal(res.status, 400);
  assert.ok(!(await res.text()).includes("SECRETKEY123"));
});

test("the room's alarm clears a stale playback record, link and all", async () => {
  const storage = memoryStorage();
  const room = new CastRoom({ storage }, {});
  const send = (path, body) =>
    room.fetch(new Request(`https://cast/${path}`, { method: "POST", body: JSON.stringify(body) }));
  await send("now", cleanNow(report()).now);
  assert.ok(storage.alarm);
  const realNow = Date.now;
  Date.now = () => realNow() + NOW_STALE_MS + 5000;
  try {
    await room.alarm();
  } finally {
    Date.now = realNow;
  }
  assert.ok(!JSON.stringify([...storage.data.values()]).includes("SECRETKEY123"));
});

test("the TV's Play on TV poll tells it at once that the iPad took over", async () => {
  const env = { CAST: castBinding() };
  fakeAuth();
  await worker.fetch(req("/cast/now", report({ session: "tvplay1" })), env);
  await worker.fetch(req("/cast/take", { profile: 1, device: ipad, name: "iPad" }), env);
  let res = await worker.fetch(req("/cast/poll", { profile: 1, device: tv, name: "TV" }), env);
  const body = await res.json();
  assert.equal(body.handedTo, "iPad");
  assert.equal(body.handedSession, "tvplay1"); // the TV's player checks it's the one
  assert.equal(body.now.name, "iPad");
  // Only once.
  res = await worker.fetch(req("/cast/poll", { profile: 1, device: tv, name: "TV" }), env);
  assert.equal((await res.json()).handedTo, undefined);
});
