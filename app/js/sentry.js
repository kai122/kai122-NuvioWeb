// Crash and error reporting to Sentry, so problems on the iPad can be seen
// and fixed. Kept light and out of the way:
// - Sentry loads after the app has started, from the copy saved with the app,
//   and if it can't load the app carries on as normal.
// - Nothing is sent without a connection (flight mode) and nothing waits on it.
// - No request is changed: no tracing headers are added to add-on, debrid or
//   video requests.
// - sentryScrub.js strips titles, stream links, tokens and routes first.
// - Only the live site (GitHub Pages) reports, so local testing stays quiet.
// Open the app with ?sentry-test in the address to send a test error.
import {
  scrubEvent,
  scrubTransaction,
  scrubSpan,
  scrubLog,
  scrubBreadcrumb
} from "./sentryScrub.js";

// A DSN only lets someone send errors to this project; it is meant to be public.
const DSN =
  "https://21caed04730d870bb731ef20970796cb@o4512595828604928.ingest.us.sentry.io/4512595845775360";

const env = window.NUVIO_TOUCH_ENV || {};
const ownOrigin = location.origin;
const live = location.hostname.endsWith("github.io");

// Errors that happen while Sentry is still loading are kept and sent after.
const early = [];
const onError = (e) => early.push(e.error || e.message);
const onRejection = (e) => early.push(e.reason);
window.addEventListener("error", onError);
window.addEventListener("unhandledrejection", onRejection);

export function sentryOptions({ release, environment } = {}) {
  return {
    dsn: DSN,
    release,
    environment,
    sendDefaultPii: false,
    // Page loads and app navigation, sampled lightly.
    tracesSampleRate: 0.1,
    // Never add tracing headers to anyone's requests.
    tracePropagationTargets: [],
    enableLogs: true,
    maxBreadcrumbs: 40,
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb, ownOrigin),
    beforeSend: (event) => scrubEvent(event, ownOrigin),
    beforeSendTransaction: (event) => scrubTransaction(event, ownOrigin),
    beforeSendSpan: (span) => scrubSpan(span, ownOrigin),
    beforeSendLog: (log) => scrubLog(log, ownOrigin)
  };
}

let sentry = null;

async function start() {
  const Sentry = await import("../vendor/sentry.min.mjs");
  Sentry.init({
    ...sentryOptions({
      release: env.release || undefined,
      environment: live ? "production" : "development"
    }),
    integrations: [Sentry.browserTracingIntegration()]
  });
  Sentry.setTag(
    "app_mode",
    matchMedia("(display-mode: standalone)").matches ? "home-screen" : "browser"
  );
  sentry = Sentry;
  window.removeEventListener("error", onError);
  window.removeEventListener("unhandledrejection", onRejection);
  for (const err of early.splice(0)) Sentry.captureException(err);
  if (new URLSearchParams(location.search).has("sentry-test")) {
    Sentry.captureException(new Error("Nuvio test error: Sentry is connected"));
    Sentry.logger.info("Nuvio Sentry test log");
  }
}

// For code that catches an error itself but still wants it reported.
export function reportError(err, context) {
  sentry?.captureException(err, context ? { extra: context } : undefined);
}

if (live) {
  // Let the app draw first.
  setTimeout(() => start().catch(() => {}), 0);
} else {
  window.removeEventListener("error", onError);
  window.removeEventListener("unhandledrejection", onRejection);
}
