// Tests for the Live TV helpers (app/js/liveCore.js) and the channel list
// (app/live/channels.json).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COLLECTIONS,
  groupByCollection,
  parseM3u,
  groupByTitle,
  xmltvTime,
  decodeXml,
  parseXmltv,
  nowNext,
  nameKey,
  masterInfo,
  qualityLabel,
  orderUrls,
  hostOf
} from "../../app/js/liveCore.js";

const M3U = [
  '#EXTM3U x-tvg-url="https://guide.example.com/epg.xml,https://other.example.com/b.xml"',
  '#EXTINF:-1 tvg-id="fifa.plus" tvg-logo="https://img.example.com/fifa.png" group-title="Football",FIFA+, English',
  "#EXTVLCOPT:http-user-agent=Mozilla/5.0",
  "https://a.example.com/fifa/playlist.m3u8",
  '#EXTINF:-1 tvg-id="rb.tv" group-title="Motorsport",Red Bull TV',
  "rtmp://not-http.example.com/live",
  '#EXTINF:-1 group-title="Motorsport",Red Bull TV Backup',
  "https://b.example.com/rb/playlist.m3u8",
  "#EXTINF:-1,No Group",
  "http://c.example.com/plain.m3u8"
].join("\r\n");

test("parseM3u reads the guide link from the header", () => {
  const { guide } = parseM3u(M3U);
  assert.equal(guide, "https://guide.example.com/epg.xml");
  assert.equal(
    parseM3u('#EXTM3U url-tvg="https://g.example.com/x.xml"').guide,
    "https://g.example.com/x.xml"
  );
  assert.equal(parseM3u("#EXTM3U").guide, "");
});

test("parseM3u reads EXTINF attributes and the name after the last comma", () => {
  const { channels } = parseM3u("\uFEFF" + M3U);
  assert.equal(channels.length, 3);
  assert.deepEqual(channels[0], {
    name: "English",
    logo: "https://img.example.com/fifa.png",
    group: "Football",
    tvgId: "fifa.plus",
    url: "https://a.example.com/fifa/playlist.m3u8"
  });
  assert.equal(channels[1].name, "Red Bull TV Backup");
  assert.equal(channels[1].group, "Motorsport");
  assert.equal(channels[1].tvgId, "");
  assert.equal(channels[2].name, "No Group");
  assert.equal(channels[2].group, "");
  assert.equal(channels[2].url, "http://c.example.com/plain.m3u8");
});

test("parseM3u skips EXTVLCOPT lines and drops links that aren't http", () => {
  const { channels } = parseM3u(M3U);
  assert.ok(channels.every((c) => /^https?:\/\//.test(c.url)));
  assert.ok(!channels.some((c) => c.url.includes("EXTVLCOPT")));
  // The rtmp link took its EXTINF with it, so Red Bull TV isn't listed.
  assert.ok(!channels.some((c) => c.name === "Red Bull TV"));
});

test("parseM3u gives a bare link its own url as the name, and honours limit", () => {
  const { channels } = parseM3u("#EXTM3U\nhttps://x.example.com/a.m3u8");
  assert.deepEqual(channels, [
    {
      name: "https://x.example.com/a.m3u8",
      logo: "",
      group: "",
      tvgId: "",
      url: "https://x.example.com/a.m3u8"
    }
  ]);
  assert.equal(parseM3u(M3U, { limit: 2 }).channels.length, 2);
  assert.deepEqual(parseM3u("").channels, []);
  assert.deepEqual(parseM3u(null).channels, []);
});

test("groupByTitle keeps playlist order and names the empty group Channels", () => {
  const { channels } = parseM3u(M3U);
  const groups = groupByTitle(channels);
  assert.deepEqual(
    groups.map((g) => [g.label, g.channels.length]),
    [
      ["Football", 1],
      ["Motorsport", 1],
      ["Channels", 1]
    ]
  );
  assert.deepEqual(groupByTitle([]), []);
});

test("xmltvTime reads times with and without a zone", () => {
  const utc = Date.UTC(2026, 11, 26, 21, 0, 0);
  assert.equal(xmltvTime("20261226210000 +0000"), utc);
  assert.equal(xmltvTime("20261226210000"), utc);
  // +0700 is seven hours ahead of UTC, so 21:00 there is 14:00 UTC.
  assert.equal(xmltvTime("20261226210000 +0700"), Date.UTC(2026, 11, 26, 14, 0, 0));
  // -0500 is five hours behind, so 21:00 there is 02:00 UTC the next day.
  assert.equal(xmltvTime("20261226210000 -0500"), Date.UTC(2026, 11, 27, 2, 0, 0));
  // +0530 has minutes too.
  assert.equal(xmltvTime("20261226210000 +0530"), Date.UTC(2026, 11, 26, 15, 30, 0));
  // Seconds are optional.
  assert.equal(xmltvTime("202612262100"), utc);
  assert.ok(Number.isNaN(xmltvTime("")));
  assert.ok(Number.isNaN(xmltvTime("not a time")));
});

test("decodeXml turns entities back into text", () => {
  assert.equal(
    decodeXml("Tom &amp; Jerry &lt;Live&gt; &quot;x&quot; &apos;y&apos;"),
    `Tom & Jerry <Live> "x" 'y'`
  );
  assert.equal(decodeXml("caf&#233; &#xE9;"), "café é");
  assert.equal(decodeXml("&nbsp;stays"), "&nbsp;stays");
  assert.equal(decodeXml(null), "");
});

const at = (h, m = 0) => Date.UTC(2026, 11, 26, h, m, 0);
const XMLTV = `<?xml version="1.0"?>
<tv>
  <channel id="fifa.plus"><display-name lang="en">FIFA+</display-name><display-name>FIFA Plus</display-name></channel>
  <channel id="rb&amp;tv"><display-name>Red Bull &amp; TV</display-name></channel>
  <programme start="20261226200000 +0000" stop="20261226210000 +0000" channel="fifa.plus"><title>Second</title><desc>Two &amp; three</desc></programme>
  <programme start="20261226180000 +0000" stop="20261226190000 +0000" channel="fifa.plus"><title>First</title></programme>
  <programme start="20261226100000 +0000" stop="20261226110000 +0000" channel="fifa.plus"><title>Old</title></programme>
  <programme start="20261226190000 +0000" stop="20261226200000 +0000" channel="rb&amp;tv"><title lang="en">Race</title></programme>
</tv>`;

test("parseXmltv reads channel display names", () => {
  const { names } = parseXmltv(XMLTV);
  assert.deepEqual(names["fifa.plus"], ["FIFA+", "FIFA Plus"]);
  assert.deepEqual(names["rb&tv"], ["Red Bull & TV"]);
});

test("parseXmltv sorts each channel's programmes by start", () => {
  const { programmes } = parseXmltv(XMLTV);
  assert.deepEqual(
    programmes["fifa.plus"].map((p) => p.title),
    ["Old", "First", "Second"]
  );
  const second = programmes["fifa.plus"][2];
  assert.equal(second.start, at(20));
  assert.equal(second.stop, at(21));
  assert.equal(second.desc, "Two & three");
  assert.equal(programmes["fifa.plus"][1].desc, "");
  assert.equal(programmes["rb&tv"][0].title, "Race");
});

test("parseXmltv keeps only programmes inside the from/to window", () => {
  const { programmes } = parseXmltv(XMLTV, { from: at(12), to: at(20) });
  // Old ended before from, Second starts at to (not before it).
  assert.deepEqual(
    programmes["fifa.plus"].map((p) => p.title),
    ["First"]
  );
  // A programme still running at from is kept.
  const running = parseXmltv(XMLTV, { from: at(18, 30), to: at(23) });
  assert.deepEqual(
    running.programmes["fifa.plus"].map((p) => p.title),
    ["First", "Second"]
  );
});

test("parseXmltv keeps only wanted channels when a set is given", () => {
  const { programmes, names } = parseXmltv(XMLTV, { wanted: new Set(["rb&tv"]) });
  assert.deepEqual(Object.keys(programmes), ["rb&tv"]);
  // Names are still all read.
  assert.ok(names["fifa.plus"]);
  assert.deepEqual(parseXmltv(""), { names: {}, icons: {}, programmes: {} });
});

test("parseXmltv reads each channel's https logo", () => {
  const xml =
    '<tv><channel id="a"><display-name>A</display-name><icon src="https://x.example/a.png"/></channel>' +
    '<channel id="b"><display-name>B</display-name><icon src="http://x.example/b.png"/></channel></tv>';
  assert.deepEqual(parseXmltv(xml).icons, { a: "https://x.example/a.png" });
});

test("nowNext finds what's on now and next", () => {
  const list = parseXmltv(XMLTV).programmes["fifa.plus"];
  const inside = nowNext(list, at(18, 30));
  assert.equal(inside.now.title, "First");
  assert.equal(inside.next.title, "Second");
  // At the very end of the last show nothing is on and nothing is next.
  assert.deepEqual(nowNext(list, at(21)), { now: null, next: null });
  // In the gap between Old and First, nothing is on and First is next.
  const gap = nowNext(list, at(15));
  assert.equal(gap.now, null);
  assert.equal(gap.next.title, "First");
  // The last show has no next.
  assert.equal(nowNext(list, at(20, 30)).next, null);
  assert.deepEqual(nowNext([], at(12)), { now: null, next: null });
  assert.deepEqual(nowNext(null, at(12)), { now: null, next: null });
});

test("nameKey matches the same channel written different ways", () => {
  const key = nameKey("FIFA+ (720p)");
  assert.equal(key, "fifaplus");
  assert.equal(nameKey("FIFA Plus"), key);
  assert.equal(nameKey("fifa+ HD"), key);
  assert.equal(nameKey("Red Bull TV [Geo]"), "redbull");
  assert.equal(nameKey("Tom & Jerry"), "tomandjerry");
  assert.notEqual(nameKey("FIFA+ Women"), key);
  assert.equal(nameKey(null), "");
});

test("masterInfo picks the best resolution and frame rate", () => {
  const master = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,FRAME-RATE=25.000",
    "low.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,FRAME-RATE=25.000",
    "hd25.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=50.000",
    "hd50.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,FRAME-RATE=59.940",
    "mid.m3u8"
  ].join("\n");
  assert.deepEqual(masterInfo(master), { height: 1080, fps: 50, variants: 4 });
  const media = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n";
  assert.deepEqual(masterInfo(media), { height: 0, fps: 0, variants: 0 });
  assert.deepEqual(masterInfo(""), { height: 0, fps: 0, variants: 0 });
});

test("qualityLabel names the picture", () => {
  assert.equal(qualityLabel({ height: 0 }), "");
  assert.equal(qualityLabel(), "");
  assert.equal(qualityLabel({ height: 720 }), "720p");
  assert.equal(qualityLabel({ height: 720, fps: 25 }), "720p");
  assert.equal(qualityLabel({ height: 1080, fps: 30 }), "1080p");
  assert.equal(qualityLabel({ height: 1080, fps: 50 }), "1080p · 50 fps");
  assert.equal(qualityLabel({ height: 2160 }), "4K");
  assert.equal(qualityLabel({ height: 480 }), "SD");
});

test("orderUrls puts failed links last and drops empty ones", () => {
  assert.deepEqual(orderUrls(["a", "", "b", "c"], new Set(["a"])), ["b", "c", "a"]);
  assert.deepEqual(orderUrls(["a", "b"]), ["a", "b"]);
  assert.deepEqual(orderUrls(null), []);
});

test("hostOf gives the link's host", () => {
  assert.equal(
    hostOf("https://rbmn-live.akamaized.net/hls/live/master.m3u8"),
    "rbmn-live.akamaized.net"
  );
  assert.equal(hostOf("http://example.com:8080/a"), "example.com:8080");
  assert.equal(hostOf("not a link"), "");
  assert.equal(hostOf(undefined), "");
});

test("groupByCollection follows COLLECTIONS order and drops empty ones", () => {
  const channels = [
    { id: "cricket-1", collections: ["cricket"] },
    { id: "redbull", collections: ["general", "motorsport"] },
    { id: "fifa", collections: ["football"] },
    { id: "none" }
  ];
  const groups = groupByCollection(channels);
  const order = COLLECTIONS.map((c) => c.id);
  const ids = groups.map((g) => g.id);
  assert.deepEqual(ids, ["football", "motorsport", "cricket", "general"]);
  assert.deepEqual(
    ids,
    order.filter((id) => ids.includes(id))
  );
  // A channel in two collections appears in both.
  assert.deepEqual(
    groups.find((g) => g.id === "motorsport").channels.map((c) => c.id),
    ["redbull"]
  );
  assert.deepEqual(
    groups.find((g) => g.id === "general").channels.map((c) => c.id),
    ["redbull"]
  );
  assert.equal(groups[0].label, "Football");
  assert.deepEqual(groupByCollection([]), []);
});

// --- The channel list ---------------------------------------------------------------

const list = JSON.parse(
  readFileSync(new URL("../../app/live/channels.json", import.meta.url), "utf8")
);
const BANNED = ["omxx", "rezofoot", "aynaott", "smartplaytv", "thaimomo", "jmp2.uk", "workers.dev"];

test("channels.json lists channels with unique ids, names and https links", () => {
  assert.ok(Array.isArray(list.channels) && list.channels.length > 0);
  const ids = new Set();
  const urls = new Set();
  const collectionIds = new Set(COLLECTIONS.map((c) => c.id));
  for (const ch of list.channels) {
    assert.ok(
      typeof ch.id === "string" && ch.id,
      `channel without an id: ${JSON.stringify(ch).slice(0, 80)}`
    );
    assert.ok(!ids.has(ch.id), `duplicate id ${ch.id}`);
    ids.add(ch.id);
    assert.ok(typeof ch.name === "string" && ch.name.trim(), `${ch.id} has no name`);
    assert.ok(Array.isArray(ch.urls) && ch.urls.length > 0, `${ch.id} has no links`);
    assert.ok(
      ch.urls.some((u) => u.startsWith("https://")),
      `${ch.id} has no https link`
    );
    for (const u of ch.urls) {
      assert.ok(!urls.has(u), `${ch.id}: link listed twice ${u}`);
      urls.add(u);
    }
    for (const c of ch.collections || [])
      assert.ok(collectionIds.has(c), `${ch.id}: unknown collection ${c}`);
  }
});

test("channels.json links only owner or platform feeds", () => {
  for (const ch of list.channels) {
    for (const u of ch.urls) {
      const host = new URL(u).hostname.toLowerCase();
      assert.ok(!/^\d{1,3}(\.\d{1,3}){3}$/.test(host), `${ch.id}: raw IP host ${host}`);
      assert.ok(!host.includes(":") && !host.startsWith("["), `${ch.id}: raw IPv6 host ${host}`);
      for (const bad of BANNED)
        assert.ok(!host.includes(bad), `${ch.id}: host ${host} contains ${bad}`);
    }
  }
});
