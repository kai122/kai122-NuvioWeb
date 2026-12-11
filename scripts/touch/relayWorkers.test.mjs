// Tests for the Cloudflare workers in relay/ (run with: node --test scripts/touch).
import test from "node:test";
import assert from "node:assert/strict";

function kv() {
  const data = new Map();
  return {
    data,
    async list({ prefix }) {
      return {
        keys: [...data.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
        list_complete: true
      };
    },
    async get(name) {
      return data.has(name) ? JSON.parse(data.get(name)) : null;
    },
    async put(name, value) {
      data.set(name, value);
    },
    async delete(name) {
      data.delete(name);
    }
  };
}

const day = 86400000;
function cinemeta(episodesById) {
  return async (url) => {
    const id = /series\/(tt\d+)\.json/.exec(String(url))?.[1];
    return new Response(JSON.stringify({ meta: { videos: episodesById(id) } }), { status: 200 });
  };
}

test("alerts worker checks long show lists over several runs", async () => {
  const { checkAll } = await import("../../relay/alerts-worker.js");
  const SUBS = kv();
  const shows = Array.from({ length: 60 }, (_, i) => ({ id: `tt${1000 + i}`, name: `Show ${i}` }));
  SUBS.data.set(
    "sub:a",
    JSON.stringify({ endpoint: "https://web.push.apple.com/x", shows, seen: {}, pending: [] })
  );
  const asked = [];
  globalThis.fetch = async (url, init) => {
    asked.push(String(url));
    return cinemeta(() => [
      { season: 1, episode: 1, released: new Date(Date.now() - day).toISOString() }
    ])(url, init);
  };
  await checkAll({ SUBS });
  let record = await SUBS.get("sub:a");
  assert.equal(asked.length, 40, "first run stays inside the request budget");
  assert.equal(record.nextShow, 40);
  asked.length = 0;
  await checkAll({ SUBS });
  record = await SUBS.get("sub:a");
  assert.ok(
    asked.some((u) => u.includes("tt1059")),
    "second run reaches the shows the first one didn't"
  );
  assert.ok(
    asked.some((u) => u.includes("tt1000")),
    "and wraps round to the start"
  );
});

test("alerts worker announces only newer episodes, and breaks same-day ties by season", async () => {
  const { checkAll } = await import("../../relay/alerts-worker.js");
  const SUBS = kv();
  const t1 = new Date(Date.now() - 10 * day).toISOString();
  const t2 = new Date(Date.now() - 2 * day).toISOString();
  let videos = [{ season: 1, episode: 10, released: t1 }];
  SUBS.data.set(
    "sub:b",
    JSON.stringify({
      endpoint: "https://web.push.apple.com/y",
      shows: [{ id: "tt1", name: "A" }],
      seen: {},
      pending: []
    })
  );
  const pushes = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("push.apple.com")) {
      pushes.push(url);
      return new Response(null, { status: 201 });
    }
    return cinemeta(() => videos)(url, init);
  };
  const env = { SUBS, VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "" };
  await checkAll(env); // first run: just remembers
  // Same release date, data now lists an older episode: not "new".
  videos = [{ season: 1, episode: 9, released: t1 }];
  await checkAll(env);
  assert.equal((await SUBS.get("sub:b")).pending.length, 0);
  // Two on one day: S2E1 is the latest, not S1E12.
  videos = [
    { season: 2, episode: 1, released: t2 },
    { season: 1, episode: 12, released: t2 }
  ];
  await checkAll(env).catch(() => {}); // the push itself needs real keys
  const pending = (await SUBS.get("sub:b"))?.pending || [];
  assert.equal(pending.length, 1);
  assert.equal(pending[0].season, 2);
  assert.equal(pending[0].episode, 1);
});

test("stream relay keeps only server names in problem reports", async () => {
  const worker = (await import("../../relay/stream-worker.js")).default;
  const LOG = kv();
  const report = {
    stage: "cant-play",
    note: "Direct: Error fetching https://debrid.example/abc123SECRET/file.mkv?token=x",
    audio: ["see http://host.example/key/1"]
  };
  const response = await worker.fetch(
    new Request("https://relay.example/log", {
      method: "POST",
      headers: { Origin: "https://kai122.github.io", "CF-Connecting-IP": "1.1.1.1" },
      body: JSON.stringify(report)
    }),
    { LOG }
  );
  assert.equal(response.status, 204);
  const stored = [...LOG.data.values()][0];
  assert.ok(!stored.includes("SECRET"), stored);
  assert.ok(!stored.includes("/key/1"), stored);
  assert.ok(stored.includes("<debrid.example>"));
});

test("stream relay slows down a flood of reports", async () => {
  const worker = (await import("../../relay/stream-worker.js")).default;
  const LOG = kv();
  let last = 0;
  for (let i = 0; i < 25; i += 1) {
    const response = await worker.fetch(
      new Request("https://relay.example/log", {
        method: "POST",
        headers: { Origin: "https://kai122.github.io", "CF-Connecting-IP": "2.2.2.2" },
        body: "{}"
      }),
      { LOG }
    );
    last = response.status;
  }
  assert.equal(last, 429);
  assert.ok(LOG.data.size <= 20);
});

test("IntroDB relay answers with CORS when IntroDB is down", async () => {
  const worker = (await import("../../relay/introdb-worker.js")).default;
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  globalThis.fetch = async () => {
    throw new Error("network down");
  };
  const response = await worker.fetch(
    new Request("https://relay.example/segments?imdb_id=tt0903747&season=1&episode=2"),
    {},
    { waitUntil() {} }
  );
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
});

test("alerts worker doesn't bring back a list the device collected mid-run", async () => {
  const { checkAll } = await import("../../relay/alerts-worker.js");
  const SUBS = kv();
  const old = { id: "tt9", name: "Old", season: 1, episode: 1 };
  SUBS.data.set(
    "sub:c",
    JSON.stringify({
      endpoint: "https://web.push.apple.com/z",
      shows: [{ id: "tt9", name: "Old" }],
      seen: { tt9: "1x1" },
      seenAt: { tt9: Date.now() - 9 * day },
      pending: [old],
      checkedAt: 1,
      notifiedAt: Date.now()
    })
  );
  globalThis.fetch = async (url, init) => {
    // The device collects its list while the lookup is running.
    const record = JSON.parse(SUBS.data.get("sub:c"));
    record.pending = [];
    record.notifiedAt = 0;
    SUBS.data.set("sub:c", JSON.stringify(record));
    return cinemeta(() => [
      { season: 1, episode: 1, released: new Date(Date.now() - 9 * day).toISOString() }
    ])(url, init);
  };
  await checkAll({ SUBS });
  assert.deepEqual((await SUBS.get("sub:c")).pending, []);
});

test("stream relay only relays listed hosts when ALLOWED_HOSTS is set", async () => {
  const worker = (await import("../../relay/stream-worker.js")).default;
  globalThis.fetch = async () =>
    new Response("x", { status: 200, headers: { "content-type": "video/x-matroska" } });
  const ask = (u, env) =>
    worker.fetch(
      new Request(`https://relay.example/?u=${encodeURIComponent(u)}`, {
        headers: { Origin: "https://kai122.github.io" }
      }),
      env
    );
  const env = { ALLOWED_HOSTS: "torrentio.strem.fun, torbox.app" };
  assert.equal((await ask("https://torrentio.strem.fun/a/b.mkv", env)).status, 200);
  assert.equal((await ask("https://cdn.torbox.app/b.mkv", env)).status, 200);
  assert.equal((await ask("https://evil.example/b.mkv", env)).status, 403);
  assert.equal((await ask("https://evil.example/b.mkv", {})).status, 200);
});
