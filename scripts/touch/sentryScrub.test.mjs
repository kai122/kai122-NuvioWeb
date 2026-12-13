import { test } from "node:test";
import assert from "node:assert/strict";
import {
  scrubUrl,
  scrubText,
  scrubEvent,
  scrubTransaction,
  scrubBreadcrumb,
  scrubLog
} from "../../app/js/sentryScrub.js";

const OWN = "https://kai122.github.io";
const TOKEN = "AbCdEf0123456789AbCdEf0123456789xyz";

test("own files keep their path, but not the query or route", () => {
  assert.equal(
    scrubUrl(`${OWN}/kai122-NuvioWeb/app/js/main.js?v=1#/detail/tv/1399`, OWN),
    `${OWN}/kai122-NuvioWeb/app/js/main.js`
  );
});

test("other sites keep only the site", () => {
  assert.equal(
    scrubUrl(`https://torrentio.strem.fun/realdebrid=${TOKEN}/stream/series/tt0903747.json`, OWN),
    "https://torrentio.strem.fun"
  );
  assert.equal(scrubUrl("blob:https://kai122.github.io/1234-5678", OWN), "blob:");
});

test("links and tokens inside messages are blanked", () => {
  const out = scrubText(
    `Failed to load https://real-debrid.com/d/${TOKEN}/Breaking.Bad.S01E01.mkv (key ${TOKEN})`,
    OWN
  );
  assert.equal(out, "Failed to load https://real-debrid.com (key [token])");
});

test("click and console breadcrumbs are dropped, fetch ones scrubbed", () => {
  assert.equal(
    scrubBreadcrumb({ category: "ui.click", message: 'img[alt="Breaking Bad"]' }, OWN),
    null
  );
  assert.equal(scrubBreadcrumb({ category: "console", message: "Breaking Bad" }, OWN), null);
  const crumb = scrubBreadcrumb(
    { category: "fetch", data: { url: `https://api.example.com/x?token=${TOKEN}`, method: "GET" } },
    OWN
  );
  assert.deepEqual(crumb.data, { url: "https://api.example.com", method: "GET" });
  const nav = scrubBreadcrumb(
    {
      category: "navigation",
      data: { from: `${OWN}/a/app/#/detail/tv/1`, to: `${OWN}/a/app/#/player/x` }
    },
    OWN
  );
  assert.deepEqual(nav.data, { from: `${OWN}/a/app/`, to: `${OWN}/a/app/` });
});

test("error events lose the user, request details and links", () => {
  const event = scrubEvent(
    {
      user: { ip_address: "1.2.3.4" },
      request: {
        url: `${OWN}/a/app/?x=1#/detail/tv/1399`,
        query_string: "x=1",
        headers: { "User-Agent": "iPad", Referer: `${OWN}/a/app/#/detail` }
      },
      exception: {
        values: [
          {
            value: `fetch failed for https://x.example/${TOKEN}`,
            stacktrace: { frames: [{ filename: `${OWN}/a/app/js/player.js?v=2`, vars: { a: 1 } }] }
          }
        ]
      },
      breadcrumbs: [{ category: "ui.click" }, { category: "navigation", data: {} }],
      extra: { link: `https://x.example/${TOKEN}` }
    },
    OWN
  );
  assert.equal(event.user, undefined);
  assert.equal(event.request.url, `${OWN}/a/app/`);
  assert.equal(event.request.query_string, undefined);
  assert.deepEqual(event.request.headers, { "User-Agent": "iPad" });
  assert.equal(event.exception.values[0].value, "fetch failed for https://x.example");
  assert.equal(
    event.exception.values[0].stacktrace.frames[0].filename,
    `${OWN}/a/app/js/player.js`
  );
  assert.equal(event.exception.values[0].stacktrace.frames[0].vars, undefined);
  assert.equal(event.breadcrumbs.length, 1);
  assert.equal(event.extra.link, "https://x.example");
});

test("timings lose stream links", () => {
  const event = scrubTransaction(
    {
      transaction: "/a/app/",
      spans: [
        {
          description: `GET https://debrid.example/dl/${TOKEN}/file.mkv`,
          data: {
            "http.url": `https://debrid.example/dl/${TOKEN}/file.mkv`,
            "url.full": "https://a.b/c?d"
          }
        }
      ]
    },
    OWN
  );
  assert.equal(event.spans[0].description, "GET https://debrid.example");
  assert.deepEqual(event.spans[0].data, {
    "http.url": "https://debrid.example",
    "url.full": "https://a.b"
  });
});

test("logs are scrubbed", () => {
  const log = scrubLog(
    { message: `saved https://x.example/${TOKEN}`, attributes: { u: "https://y.example/z" } },
    OWN
  );
  assert.equal(log.message, "saved https://x.example");
  assert.deepEqual(log.attributes, { u: "https://y.example" });
});
