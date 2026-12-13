# Vendored libraries

- `hls.min.mjs`: [hls.js](https://github.com/video-dev/hls.js) 1.7.3
  (`dist/hls.min.mjs` from the npm package), used by `js/screens/player.js`
  to play HLS streams in browsers that can't play HLS themselves (the TV's
  browser). Licensed under the Apache License 2.0 (`hls.LICENSE.txt`);
  unmodified. Loaded only for an HLS stream the browser can't play natively,
  so never on the iPad.
- `mediabunny.min.mjs`: [Mediabunny](https://github.com/Vanilagy/mediabunny)
  1.66.0 (`dist/bundles/mediabunny.min.mjs` from the npm package), used by
  `js/remux.js` to repackage MKV files into MP4 in the browser. Licensed under
  the Mozilla Public License 2.0 (`mediabunny.LICENSE.txt`); unmodified.
  Loaded only when an MKV is played.
- `sentry.min.mjs`: the [Sentry](https://github.com/getsentry/sentry-javascript)
  browser SDK 11.27.0 (`@sentry/browser` from npm), bundled into one ES module
  with esbuild (`export { init, captureException, captureMessage,
  browserTracingIntegration, logger, setTag, setContext, addBreadcrumb, flush }
  from "@sentry/browser"`, `--bundle --format=esm --minify --target=es2020`).
  Licensed under the MIT License (`sentry.LICENSE.txt`). Loaded by
  `js/sentry.js` after the app starts, on the live site only.
