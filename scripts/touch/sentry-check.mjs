// Sends one test error and one test log to Sentry through the app's own
// sentry.js and the saved Sentry copy, to check reporting end to end.
// Run by the "Check Sentry" workflow (by hand only): node scripts/touch/sentry-check.mjs
// Uses a small stand-in for the browser, set up as the live Home Screen app.
import { fileURLToPath } from "node:url";

const app = (path) => fileURLToPath(new URL(`../../app/${path}`, import.meta.url));

globalThis.window = globalThis;
globalThis.location = new URL("https://kai122.github.io/kai122-NuvioWeb/app/?sentry-test");
globalThis.document = {
  visibilityState: "visible",
  readyState: "complete",
  addEventListener() {},
  removeEventListener() {},
  querySelector: () => null,
  querySelectorAll: () => [],
  getElementsByTagName: () => []
};
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.matchMedia = () => ({ matches: true });
globalThis.NUVIO_TOUCH_ENV = {
  release: `nuvio-touch@check-${(process.env.GITHUB_SHA || "local").slice(0, 12)}`
};

const statuses = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const response = await realFetch(url, options);
  statuses.push(response.status);
  return response;
};

await import(app("js/sentry.js"));
await new Promise((resolve) => setTimeout(resolve, 3000));
const Sentry = await import(app("vendor/sentry.min.mjs"));
await Sentry.flush(10000);

console.log(`Sentry answered: ${statuses.join(", ") || "nothing was sent"}`);
// The session, the test error and the test log each go as their own envelope.
if (statuses.length < 3 || statuses.some((s) => s !== 200)) process.exit(1);
