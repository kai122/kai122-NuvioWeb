// Strips personal details from what goes to Sentry (see sentry.js).
// Nothing that names what was watched, where a stream came from, or any
// account or debrid token should leave the device:
// - web addresses keep only the site (and, for the app's own files, the path),
//   never the query, the hash (routes carry ids) or a stream's path, which
//   often holds a debrid token;
// - long token-like runs of letters and digits are blanked;
// - breadcrumbs that can hold titles (clicks, console lines) are dropped.
// Pure functions, so they can be tested outside the browser.

const URL_RE = /\b(?:https?|wss?|blob|data):[^\s"'<>()[\]{}]+/gi;
const TOKEN_RE = /\b[A-Za-z0-9_-]{32,}\b/g;
const DROP_CATEGORIES = /^(ui\.|console$|sentry\.)/;

export function scrubUrl(value, ownOrigin) {
  if (typeof value !== "string" || !value) return value;
  if (/^(blob|data):/i.test(value)) return value.slice(0, value.indexOf(":") + 1);
  let url;
  try {
    url = new URL(value, ownOrigin || undefined);
  } catch (_) {
    return scrubTokens(value.split(/[?#]/)[0]);
  }
  if (ownOrigin && url.origin === ownOrigin) return url.origin + url.pathname;
  return url.origin === "null" ? "[url]" : url.origin;
}

function scrubTokens(text) {
  return text.replace(TOKEN_RE, "[token]");
}

export function scrubText(text, ownOrigin) {
  if (typeof text !== "string" || !text) return text;
  return scrubTokens(text.replace(URL_RE, (match) => scrubUrl(match, ownOrigin)));
}

// Scrubs every string inside plain objects and arrays, in place.
export function scrubDeep(value, ownOrigin, depth = 0) {
  if (typeof value === "string") return scrubText(value, ownOrigin);
  if (!value || typeof value !== "object" || depth > 6) return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = scrubDeep(value[i], ownOrigin, depth + 1);
    return value;
  }
  for (const key of Object.keys(value)) value[key] = scrubDeep(value[key], ownOrigin, depth + 1);
  return value;
}

export function scrubBreadcrumb(crumb, ownOrigin) {
  if (!crumb || DROP_CATEGORIES.test(crumb.category || "")) return null;
  if (crumb.message) crumb.message = scrubText(crumb.message, ownOrigin);
  if (crumb.data) scrubDeep(crumb.data, ownOrigin);
  return crumb;
}

function scrubRequest(request, ownOrigin) {
  if (!request) return;
  if (request.url) request.url = scrubUrl(request.url, ownOrigin);
  delete request.query_string;
  delete request.cookies;
  delete request.data;
  if (request.headers) {
    const ua = request.headers["User-Agent"];
    request.headers = ua ? { "User-Agent": ua } : {};
  }
}

// For errors and messages.
export function scrubEvent(event, ownOrigin) {
  if (!event) return event;
  delete event.user;
  delete event.server_name;
  scrubRequest(event.request, ownOrigin);
  if (event.message) event.message = scrubText(event.message, ownOrigin);
  if (event.logentry) scrubDeep(event.logentry, ownOrigin);
  for (const ex of event.exception?.values || []) {
    if (ex.value) ex.value = scrubText(ex.value, ownOrigin);
    for (const frame of ex.stacktrace?.frames || []) {
      if (frame.filename) frame.filename = scrubUrl(frame.filename, ownOrigin);
      if (frame.abs_path) frame.abs_path = scrubUrl(frame.abs_path, ownOrigin);
      delete frame.vars;
    }
  }
  if (Array.isArray(event.breadcrumbs)) {
    event.breadcrumbs = event.breadcrumbs.map((c) => scrubBreadcrumb(c, ownOrigin)).filter(Boolean);
  }
  if (event.extra) scrubDeep(event.extra, ownOrigin);
  if (event.contexts) scrubDeep(event.contexts, ownOrigin);
  if (event.tags) scrubDeep(event.tags, ownOrigin);
  return event;
}

// For performance data (page loads and network timings).
export function scrubTransaction(event, ownOrigin) {
  scrubEvent(event, ownOrigin);
  if (event.transaction) event.transaction = scrubText(event.transaction, ownOrigin);
  for (const span of event.spans || []) scrubSpan(span, ownOrigin);
  return event;
}

export function scrubSpan(span, ownOrigin) {
  if (!span) return span;
  if (span.description) span.description = scrubText(span.description, ownOrigin);
  if (span.data) scrubDeep(span.data, ownOrigin);
  return span;
}

export function scrubLog(log, ownOrigin) {
  if (!log) return log;
  if (log.message) log.message = scrubText(log.message, ownOrigin);
  if (log.attributes) scrubDeep(log.attributes, ownOrigin);
  return log;
}
