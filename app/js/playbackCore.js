// Pure helpers for how a video plays (tested in Node, see
// scripts/touch/playbackCore.test.mjs). Keep this file free of newer
// syntax: it runs in the TV's Chrome 100.

const HLS_RE = /\.m3u8(\?|#|$)|\/hls\//i;

// An HLS stream, by its link.
export function looksHls(url) {
  return HLS_RE.test(String(url || ""));
}

// How a source plays: "remux" (MKV, repackaged in the app), "hlsjs" (HLS
// in a browser that can't play it itself, such as the TV's) or "native"
// (handed to the video element as it is).
export function playMethod({ url, mkv, canNativeHls, hasMse }) {
  if (mkv) return "remux";
  if (looksHls(url) && !canNativeHls && hasMse) return "hlsjs";
  return "native";
}

const DV_RE = /\b(DV|DoVi|Dolby ?Vision)\b/i;
const AV1_RE = /\bAV1\b/i;

// How much a TV should avoid a source: Dolby Vision (2) often shows wrong
// colours or won't play in a TV browser, AV1 (1) often won't decode. 0 is fine.
export function tvPenalty(stream) {
  if (!stream) return 0;
  const text = [
    stream.title,
    stream.name,
    stream.description,
    stream.behaviorHints && stream.behaviorHints.filename
  ]
    .filter(Boolean)
    .join(" ");
  if (DV_RE.test(text)) return 2;
  if (AV1_RE.test(text)) return 1;
  return 0;
}
