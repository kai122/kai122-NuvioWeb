// Pure helpers for how a video plays (tested in Node, see
// scripts/touch/playbackCore.test.mjs). Keep this file free of newer
// syntax: it runs in the TV's Chrome 100.

const HLS_RE = /\.m3u8(\?|#|$)|\/hls\//i;

// An HLS stream, by its link.
export function looksHls(url) {
  return HLS_RE.test(String(url || ""));
}

// How a source plays: "remux" (MKV, repackaged in the app), "hlsjs" (HLS
// in a browser that can't play it itself) or "native" (handed to the video
// element as it is). On the TV (tv: true) HLS always goes to hls.js when it
// can: VIDAA's browser may say it plays HLS and then fail to.
export function playMethod({ url, mkv, canNativeHls, hasMse, tv }) {
  if (mkv) return "remux";
  if (looksHls(url) && (tv || !canNativeHls) && hasMse) return "hlsjs";
  return "native";
}

// An MKV by its link, its title, or a file name: the add-on's (in the
// stream's hints) or the one sent with Play on TV (playback.filename).
// Comet's links and titles often don't say "mkv".
export function mkvByName(url, playback) {
  const p = playback || {};
  const s = p.stream || {};
  const hints = s.behaviorHints || {};
  return /\bmkv\b/i.test(
    [url, p.streamTitle, p.filename, hints.filename, s.title, s.description]
      .filter(Boolean)
      .join(" ")
  );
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

// Sources in the order a TV should try them: the ones it avoids (tvPenalty)
// last, the rest as they were. Each item has a .stream. Returns a new list.
export function tvOrder(list) {
  return list
    .map((item, i) => ({ item, i, penalty: tvPenalty(item.stream) }))
    .sort((a, b) => a.penalty - b.penalty || a.i - b.i)
    .map((x) => x.item);
}

// Whether an episode or film counts as watched: 95% through, past the point
// where the Next Episode prompt shows (`threshold`, in seconds), or into the
// end credits (`creditsStart`, from the skip segments). Skipping the credits
// to the next episode then ticks this one off instead of leaving it in
// Continue Watching at 90%.
export function isFinished({ time, duration, threshold = Infinity, creditsStart = null }) {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(time)) return false;
  if (time / duration >= 0.95) return true;
  // The next-episode prompt counts only near the end: set to "10 minutes
  // before the end", it would otherwise mark a short episode watched halfway.
  if (Number.isFinite(threshold) && threshold >= 0.9 * duration && time >= threshold) return true;
  return creditsStart != null && Number.isFinite(creditsStart) && time >= creditsStart;
}
