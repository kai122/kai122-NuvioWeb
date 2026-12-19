# Release calendar

Date: 2026-12-19. Asked for by kai on 19 December 2026, with a screenshot of
another app's calendar: a month grid with a poster on each day a new episode
comes out, and a list beside it (date, S1E10, show, episode title, still).
kai asked for it to be added and made better, without waiting on questions
(they fly on 20 December; their GitHub rule is to build and merge).

## Intent

See at a glance when new episodes of *your* shows come out, and get from a
date straight to the episode.

## Goals

- A Calendar page in the touch app (iPad, phone and the TV mode), reached from
  its own tab.
- Month view: a grid of days, posters on the days an episode airs, today
  marked, previous and next month.
- A list beside the grid (under it on narrow screens): what's coming up from
  today, grouped by day, with the episode still, S/E, show and episode title.
  Picking a day shows that day's episodes instead.
- Better than the example:
  - "Today", "Tomorrow" and "in 3 days" labels; aired episodes you haven't
    watched say "New", watched ones show a tick, downloaded ones a download
    mark.
  - Tapping an aired episode opens its sources (to play); an upcoming one opens
    the show at that season.
  - Several shows on one day: up to two posters and "+N".
  - Shows come from the Library *and* what you're watching (Continue Watching,
    Next Up), so a show you haven't saved still appears.
  - Works offline from the last check (the calendar is saved on the device).
  - One tap to turn on the existing new-episode alerts if they're off.
- Works with touch and with the TV remote (every day and episode is a button).

## Non-goals

- No new server, worker or key. Only the add-ons' episode lists (Cinemeta by
  default), which carry air dates for past and announced episodes.
- No films (release dates for films aren't in the episode lists).
- No new sync: each device builds its calendar from the same synced Library.

## Anti-goals

- Slowing app start: the lookups run when the Calendar opens (and reuse the
  in-memory add-on cache the badges already fill), at most every 6 hours.
- Showing other people's shows or generic "popular" releases.

## Approaches

1. **A Calendar tab with its own screen (chosen).** Same look as the example,
   reachable in one tap on iPad and TV. Costs a sixth tab (the bar is widened).
2. A Calendar button in the Library header (beside Stats). Fewer changes to
   the tab bar, but one more tap and easy to miss on the TV.
3. A "Coming up" row on Home only. Cheapest, but no month view, which is what
   kai liked.

kai asked for the feature as seen (a calendar with its own place), so 1.

## Design

- `app/js/calendarCore.js` (pure, tested in Node): `dayKey`, `monthGrid`
  (weeks starting Monday), `calendarEpisodes` (meta videos to compact
  entries in a window), `groupByDay`, `upcoming`, `relativeDay`, `episodeState`.
- `app/js/releaseCalendar.js`: which shows are yours, fetches each show's meta
  (4 at a time, up to 60 shows), keeps episodes from 60 days back to 365 ahead,
  saves them per profile (`releaseCalendar`), refreshes after 6 hours or on
  pull, announces `nuvio:calendar`.
- `app/js/screens/calendar.js`: header with month name, previous/next month
  and a Today button; grid; side list; empty state; alerts nudge.
- Detail page takes an optional season in the route
  (`#/detail/series/<id>/<season>`) to open at that season.
- Tab bar: new "Calendar" tab between Library and Downloads.

## Left to the builder

Exact spacing, poster sizes and narrow-screen breakpoints, in the app's
existing style (dark surfaces, theme accent for today).
