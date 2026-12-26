// Tests for the smart Library, Continue Watching and stats helpers.
import test from "node:test";
import assert from "node:assert/strict";
import {
  autoLibraryCandidates,
  isHidden,
  addWatchTime,
  emptyLog,
  summarize,
  formatDuration,
  tasteList,
  localDay,
  picksStillFit
} from "../../app/js/smartCore.js";

const DAY = 86400000;
const now = new Date("2026-12-13T20:00:00").getTime();

function history(show, count, at, season = 1) {
  const watched = [];
  const info = {};
  for (let e = 1; e <= count; e += 1) {
    const id = `${show}:${season}:${e}`;
    watched.push(id);
    info[id] = { contentId: show, type: "series", season, episode: e, at: at + e };
  }
  return { watched, info };
}

test("auto-add picks shows past the threshold only", () => {
  const a = history("tt1", 3, now - DAY);
  const b = history("tt2", 2, now - DAY);
  const watched = [...a.watched, ...b.watched];
  const info = { ...a.info, ...b.info };
  const out = autoLibraryCandidates({ watched, info, threshold: 3 });
  assert.deepEqual(
    out.map((x) => x.id),
    ["tt1"]
  );
  assert.equal(autoLibraryCandidates({ watched, info, threshold: 2 }).length, 2);
});

test("auto-add skips saved, removed, old and special-only shows", () => {
  const a = history("tt1", 4, now - DAY);
  const b = history("tt2", 4, now - DAY);
  const c = history("tt3", 4, now - 60 * DAY);
  const d = history("tt4", 4, now - DAY, 0);
  const watched = [...a.watched, ...b.watched, ...c.watched, ...d.watched];
  const info = { ...a.info, ...b.info, ...c.info, ...d.info };
  const out = autoLibraryCandidates({
    watched,
    info,
    library: [{ id: "tt1" }],
    skip: ["tt2"],
    since: now - 14 * DAY
  });
  assert.deepEqual(out, []);
});

test("auto-add only counts episodes still marked watched", () => {
  const a = history("tt1", 3, now - DAY);
  const out = autoLibraryCandidates({ watched: a.watched.slice(0, 2), info: a.info });
  assert.equal(out.length, 0);
});

test("a removed Continue Watching entry stays hidden until something newer", () => {
  const hidden = { tt1: 1000 };
  assert.equal(isHidden({ metaId: "tt1", updatedAt: 900 }, hidden), true);
  assert.equal(isHidden({ metaId: "tt1", updatedAt: 1000 }, hidden), true);
  assert.equal(isHidden({ metaId: "tt1", updatedAt: 1001 }, hidden), false);
  assert.equal(isHidden({ metaId: "tt2", updatedAt: 1 }, hidden), false);
  assert.equal(isHidden({ videoId: "tt9" }, { tt9: 5 }), true, "movies key on videoId");
});

test("watch time adds up by day, title and hour, and caps odd values", () => {
  let log = emptyLog();
  const at = new Date("2026-12-13T21:15:00").getTime();
  log = addWatchTime(log, {
    metaId: "tt1",
    at,
    seconds: 600,
    title: { name: "Show", type: "series", genres: ["Drama"] }
  });
  log = addWatchTime(log, { metaId: "tt1", at, seconds: 99999 });
  log = addWatchTime(log, { metaId: "tt2", at, seconds: -5 });
  const day = log.days[localDay(at)];
  assert.equal(day.s, 600 + 3600);
  assert.equal(day.t.tt1, 4200);
  assert.equal(day.t.tt2, undefined);
  assert.equal(log.hours[21], 4200);
  assert.equal(log.titles.tt1.n, "Show");
  assert.deepEqual(log.titles.tt1.g, ["Drama"]);
});

test("old days are dropped after about a year", () => {
  let log = emptyLog();
  log = addWatchTime(log, { metaId: "a", at: now - 500 * DAY, seconds: 60 });
  log = addWatchTime(log, { metaId: "a", at: now, seconds: 60 });
  assert.deepEqual(Object.keys(log.days), [localDay(now)]);
});

test("summary covers week, month, top shows, genres, streak and parts of day", () => {
  let log = emptyLog();
  for (let i = 0; i < 3; i += 1)
    log = addWatchTime(log, {
      metaId: "tt1",
      at: now - i * DAY,
      seconds: 1800,
      title: { name: "Show One", type: "series", genres: ["Drama"] }
    });
  log = addWatchTime(log, {
    metaId: "tt2",
    at: now - 10 * DAY,
    seconds: 3600,
    title: { name: "Film", type: "movie", genres: ["Action"] }
  });
  const a = history("tt1", 2, now - DAY);
  const s = summarize({
    log,
    info: { ...a.info, tt2: { type: "movie", at: now - 10 * DAY } },
    watched: [...a.watched, "tt2"],
    now
  });
  assert.equal(s.weekSeconds, 5400);
  assert.equal(s.monthSeconds, 9000);
  assert.equal(s.topShows[0].name, "Show One");
  assert.equal(s.topShows[1].name, "Film");
  assert.equal(s.genres.length, 2);
  assert.equal(s.streak, 3);
  assert.equal(s.episodes30, 2);
  assert.equal(s.movies30, 1);
  assert.equal(s.last14.length, 14);
  assert.equal(s.parts.find((p) => p.name === "Evening").seconds, 9000);
});

test("durations read naturally", () => {
  assert.equal(formatDuration(0), "0m");
  assert.equal(formatDuration(45 * 60), "45m");
  assert.equal(formatDuration(3600), "1h");
  assert.equal(formatDuration(5400), "1h 30m");
});

test("taste list puts most-watched first, then recent and saved, without repeats", () => {
  let log = emptyLog();
  log = addWatchTime(log, {
    metaId: "a",
    at: now,
    seconds: 100,
    title: { name: "Less", type: "series", year: 2020 }
  });
  log = addWatchTime(log, {
    metaId: "b",
    at: now,
    seconds: 900,
    title: { name: "Most", type: "movie" }
  });
  const out = tasteList({
    log,
    extra: [
      { name: "Recent", type: "series" },
      { name: "most", type: "movie" }
    ],
    library: [{ name: "Saved", type: "movie", year: "1999" }]
  });
  assert.deepEqual(
    out.map((x) => x.t),
    ["Most", "Less", "Recent", "Saved"]
  );
  assert.deepEqual(out[1], { t: "Less", k: "tv", y: "2020" });
  assert.equal(out[3].k, "movie");
});

test("picksStillFit keeps a day's picks when only the order of shows changed", () => {
  const items = [{ name: "Dark" }];
  const cached = { at: now - 3600000, names: ["a", "b", "c", "d", "e", "f", "g", "h"], items };
  assert.equal(picksStillFit(cached, ["h", "g", "f", "e", "d", "c", "b", "a"], now), true);
  // One show swapped out of eight: still close enough.
  assert.equal(picksStillFit(cached, ["a", "b", "c", "d", "e", "f", "g", "z"], now), true);
  // Three swapped: new picks.
  assert.equal(picksStillFit(cached, ["a", "b", "c", "d", "e", "x", "y", "z"], now), false);
  // A day old: new picks.
  assert.equal(picksStillFit({ ...cached, at: now - DAY - 1 }, cached.names, now), false);
});

test("picksStillFit asks again when a new viewer adds a show", () => {
  const cached = { at: now - 60000, names: ["a", "b"], items: [] };
  assert.equal(picksStillFit(cached, ["b", "a"], now), true);
  assert.equal(picksStillFit(cached, ["a", "b", "c"], now), false);
  // Old caches (no names kept) and missing ones: ask.
  assert.equal(picksStillFit({ at: now, sig: "a|b", items: [] }, ["a", "b"], now), false);
  assert.equal(picksStillFit(null, ["a"], now), false);
});
