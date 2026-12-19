// Tests for the release calendar helpers (app/js/calendarCore.js).
import test from "node:test";
import assert from "node:assert/strict";
import {
  dayKey,
  monthGrid,
  calendarEpisodes,
  groupByDay,
  upcoming,
  relativeDay,
  episodeState,
  yourShows,
  shiftMonth
} from "../../app/js/calendarCore.js";

const DAY = 86400000;
// Local noon, so the day keys don't depend on the machine's time zone.
const local = (y, m, d, hh = 12) => new Date(y, m - 1, d, hh).getTime();
const now = local(2026, 12, 19);

test("dayKey gives the local date", () => {
  assert.equal(dayKey(local(2026, 12, 4)), "2026-12-04");
  assert.equal(dayKey(local(2027, 1, 1, 0)), "2027-01-01");
});

test("monthGrid starts weeks on Monday and pads with null", () => {
  const weeks = monthGrid(2026, 11); // December 2026 (month index 11)
  // 1 December 2026 is a Tuesday.
  assert.equal(weeks[0][0], null);
  assert.equal(weeks[0][1].key, "2026-12-01");
  assert.equal(weeks[0][1].day, 1);
  const days = weeks.flat().filter(Boolean);
  assert.equal(days.length, 31);
  assert.equal(days.at(-1).key, "2026-12-31");
  for (const week of weeks) assert.equal(week.length, 7);
  // February 2027 starts on a Monday.
  assert.equal(monthGrid(2027, 1)[0][0].key, "2027-02-01");
});

test("shiftMonth moves across years", () => {
  assert.deepEqual(shiftMonth({ year: 2026, month: 11 }, 1), { year: 2027, month: 0 });
  assert.deepEqual(shiftMonth({ year: 2026, month: 0 }, -1), { year: 2025, month: 11 });
});

const meta = {
  id: "tt1",
  name: "Overgeared",
  poster: "https://img/p.jpg",
  background: "https://img/b.jpg",
  videos: [
    {
      id: "tt1:1:10",
      season: 1,
      episode: 10,
      released: new Date(local(2026, 12, 4)).toISOString(),
      title: "Perfect Metal",
      thumbnail: "https://img/10.jpg"
    },
    {
      id: "tt1:1:12",
      season: 1,
      episode: 12,
      released: new Date(local(2026, 12, 18)).toISOString(),
      name: "Satisfy"
    },
    {
      id: "tt1:1:13",
      season: 1,
      episode: 13,
      released: new Date(local(2026, 12, 25)).toISOString()
    },
    { id: "tt1:0:1", season: 0, episode: 1, released: new Date(local(2026, 12, 20)).toISOString() },
    { id: "tt1:1:1", season: 1, episode: 1, released: new Date(local(2025, 1, 1)).toISOString() },
    { id: "tt1:1:14", season: 1, episode: 14, released: "TBA" },
    { id: "tt1:2:1", season: 2, number: 1, firstAired: new Date(local(2027, 3, 1)).toISOString() }
  ]
};

test("calendarEpisodes keeps dated episodes in the window, specials out", () => {
  const list = calendarEpisodes(meta, { now });
  assert.deepEqual(
    list.map((e) => e.id),
    ["tt1:1:10", "tt1:1:12", "tt1:1:13", "tt1:2:1"]
  );
  const first = list[0];
  assert.equal(first.season, 1);
  assert.equal(first.episode, 10);
  assert.equal(first.title, "Perfect Metal");
  assert.equal(first.thumb, "https://img/10.jpg");
  assert.equal(first.day, "2026-12-04");
  assert.equal(list[1].title, "Satisfy");
  assert.equal(list[3].episode, 1);
  assert.deepEqual(calendarEpisodes(null, { now }), []);
});

test("groupByDay and upcoming", () => {
  const eps = calendarEpisodes(meta, { now }).map((e) => ({ ...e, showId: "tt1" }));
  const byDay = groupByDay(eps);
  assert.equal(byDay.get("2026-12-18").length, 1);
  assert.equal(byDay.has("2026-12-19"), false);
  const soon = upcoming(eps, { now, days: 30 });
  assert.deepEqual(
    soon.map((e) => e.id),
    ["tt1:1:13"]
  );
  // Today counts as upcoming even after the hour it aired.
  const today = [{ id: "x", t: local(2026, 12, 19, 1), day: "2026-12-19" }];
  assert.equal(upcoming(today, { now }).length, 1);
});

test("relativeDay labels", () => {
  assert.equal(relativeDay("2026-12-19", now), "Today");
  assert.equal(relativeDay("2026-12-20", now), "Tomorrow");
  assert.equal(relativeDay("2026-12-18", now), "Yesterday");
  assert.equal(relativeDay("2026-12-23", now), "In 4 days");
  assert.equal(relativeDay("2027-01-30", now), "");
  assert.equal(relativeDay("2026-12-10", now), "");
});

test("episodeState", () => {
  const ep = { id: "a", t: now - 2 * DAY };
  assert.equal(episodeState(ep, { now, watched: new Set() }), "new");
  assert.equal(episodeState(ep, { now, watched: new Set(["a"]) }), "watched");
  assert.equal(episodeState({ id: "b", t: now - 30 * DAY }, { now, watched: new Set() }), "aired");
  assert.equal(episodeState({ id: "c", t: now + DAY }, { now, watched: new Set() }), "upcoming");
});

test("yourShows: Library series, then shows being watched, no duplicates", () => {
  const shows = yourShows({
    library: [
      { id: "tt1", type: "series", name: "One", poster: "p1" },
      { id: "tt9", type: "movie", name: "Film" }
    ],
    continueWatching: [
      { metaId: "tt2", type: "series", season: 1, name: "Two", poster: "p2" },
      { metaId: "tt1", type: "series", season: 2, name: "One" },
      { metaId: "tt8", videoId: "tt8", type: "movie", name: "Film 2" }
    ],
    nextUp: { tt3: { name: "Three", poster: "p3" }, tt2: { name: "Two" } }
  });
  assert.deepEqual(
    shows.map((s) => s.id),
    ["tt1", "tt2", "tt3"]
  );
  assert.equal(shows[1].name, "Two");
  assert.equal(shows[1].poster, "p2");
  assert.equal(shows[2].name, "Three");
});
