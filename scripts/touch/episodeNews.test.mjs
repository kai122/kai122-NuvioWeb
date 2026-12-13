// Tests for the "New episode" badge helpers (app/js/newsCore.js).
import test from "node:test";
import assert from "node:assert/strict";
import {
  latestAired,
  isNewEpisode,
  newEpisodes,
  episodeLabel,
  NEW_FOR_DAYS
} from "../../app/js/newsCore.js";

const DAY = 86400000;
const now = Date.parse("2026-12-13T12:00:00Z");
const iso = (ms) => new Date(ms).toISOString();

const videos = [
  { id: "s:1:1", season: 1, episode: 1, released: iso(now - 60 * DAY) },
  { id: "s:1:2", season: 1, episode: 2, released: iso(now - 3 * DAY), title: "Two" },
  { id: "s:1:3", season: 1, episode: 3, released: iso(now + 4 * DAY) }, // not out yet
  { id: "s:0:1", season: 0, episode: 1, released: iso(now - 1 * DAY) } // special
];

test("latestAired picks the newest episode that is out, without specials", () => {
  const latest = latestAired(videos, now);
  assert.equal(latest.id, "s:1:2");
  assert.equal(latest.season, 1);
  assert.equal(latest.episode, 2);
  assert.equal(latest.title, "Two");
  assert.equal(latestAired([], now), null);
  assert.equal(latestAired([{ id: "x", season: 1, released: "soon" }], now), null);
});

test("latestAired breaks a tie on the same day by episode number", () => {
  const same = iso(now - DAY);
  const latest = latestAired(
    [
      { id: "a", season: 2, episode: 1, released: same },
      { id: "b", season: 2, number: 2, released: same }
    ],
    now
  );
  assert.equal(latest.id, "b");
  assert.equal(latest.episode, 2);
});

test("isNewEpisode: recent, unwatched and not opened since", () => {
  const latest = latestAired(videos, now);
  assert.equal(isNewEpisode(latest, { watched: new Set(), now }), true);
  assert.equal(isNewEpisode(latest, { watched: new Set(["s:1:2"]), now }), false);
  assert.equal(isNewEpisode(latest, { watched: new Set(), seenAt: now - DAY, now }), false);
  assert.equal(isNewEpisode(latest, { watched: new Set(), seenAt: now - 10 * DAY, now }), true);
  const old = { ...latest, t: now - (NEW_FOR_DAYS + 1) * DAY };
  assert.equal(isNewEpisode(old, { watched: new Set(), now }), false);
  assert.equal(isNewEpisode(null, { now }), false);
});

test("newEpisodes lists Library series with news, newest first", () => {
  const library = [
    { id: "a", type: "series" },
    { id: "b", type: "series" },
    { id: "c", type: "movie" },
    { id: "d", type: "series" }
  ];
  const cache = {
    a: { id: "a:1:5", season: 1, episode: 5, t: now - 5 * DAY },
    b: { id: "b:2:1", season: 2, episode: 1, t: now - 1 * DAY },
    c: { id: "c", season: 1, episode: 1, t: now - DAY },
    d: { id: "d:1:1", season: 1, episode: 1, t: now - 30 * DAY }
  };
  const list = newEpisodes({ library, cache, watched: new Set(), seen: {}, now });
  assert.deepEqual(
    list.map((x) => x.show.id),
    ["b", "a"]
  );
  assert.equal(episodeLabel(list[0].latest), "S2 E1");
  assert.equal(episodeLabel(null), "");
});
