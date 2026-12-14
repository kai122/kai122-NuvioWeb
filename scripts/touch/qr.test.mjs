import { test } from "node:test";
import assert from "node:assert/strict";
import { qrDataUrl } from "../../app/js/qr.js";

test("qrDataUrl makes an image of a sign-in link", async () => {
  const url = await qrDataUrl("https://nuvio.tv/tv-login?code=61f0fc8bf80a45118ee0ffe54a4372ee");
  assert.match(url, /^data:image\/gif;base64,[A-Za-z0-9+/=]+$/);
});

test("qrDataUrl gives the same image for the same link", async () => {
  const a = await qrDataUrl("https://nuvio.tv/tv-login?code=abc");
  const b = await qrDataUrl("https://nuvio.tv/tv-login?code=abc");
  assert.equal(a, b);
  assert.notEqual(a, await qrDataUrl("https://nuvio.tv/tv-login?code=abd"));
});
