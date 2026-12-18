// Automatic subtitle sync, the maths (no DOM, no audio: tested in
// scripts/touch/subSync.test.mjs).
//
// While a video plays, the player measures how loud the speech band of the
// sound is every tenth of a second (see levelsAudio.js) and keeps it by the
// video's own time. Speech comes in bursts that line up with the subtitle
// lines, so sliding the subtitles' on/off pattern along the measured sound
// and finding where the two match best gives the delay. A delay is only used
// when the match clearly stands out; otherwise nothing changes.

export const BIN_S = 0.1; // one measurement slot
export const MAX_SHIFT_S = 30; // looks this far either way
export const MIN_HEARD_S = 60; // needs this much played sound
export const MIN_CUES = 12; // and this many subtitle lines in it

// Thresholds, set on made-up and real-world-like timing (see the tests): a
// good match scores 0.3 to 0.7, and stands far above the other shifts.
const MIN_SCORE = 0.25;
const MIN_PEAK_Z = 5;
const MIN_MARGIN = 0.15;
const NEIGHBOUR_S = 1.2;
const SMOOTH_S = 2.5; // the swell taken out (see below)

// Collects speech-band levels (decibels) by video time.
export function createSpeechLog() {
  const sums = new Map(); // slot -> [sum, count]
  return {
    add(time, db) {
      if (!Number.isFinite(time) || !Number.isFinite(db) || time < 0) return;
      const slot = Math.round(time / BIN_S);
      const entry = sums.get(slot);
      if (entry) {
        entry[0] += db;
        entry[1] += 1;
      } else sums.set(slot, [db, 1]);
    },
    // Seconds of video heard so far.
    get heardSeconds() {
      return sums.size * BIN_S;
    },
    slots() {
      return [...sums.entries()]
        .map(([slot, [sum, count]]) => ({ slot, db: sum / count }))
        .sort((a, b) => a.slot - b.slot);
    },
    clear() {
      sums.clear();
    }
  };
}

// Speech-band level (dB) from an analyser's frequency data (dB per bin).
export function speechBandLevel(freqDb, sampleRate, fftSize, lowHz = 250, highHz = 3500) {
  const binHz = sampleRate / fftSize;
  const from = Math.max(1, Math.floor(lowHz / binHz));
  const to = Math.min(freqDb.length - 1, Math.ceil(highHz / binHz));
  let power = 0;
  for (let i = from; i <= to; i += 1) {
    const db = freqDb[i];
    if (Number.isFinite(db)) power += 10 ** (db / 10);
  }
  return power > 0 ? 10 * Math.log10(power) : -200;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
  return sorted[i];
}

// Finds the subtitle delay (seconds, positive = show lines later) that best
// matches the speech heard. slots: from createSpeechLog().slots(). cues:
// [{ start, end }] in seconds, as the subtitle file has them.
// Returns { ok, delay, score, z, margin, reason }.
export function findSubtitleDelay(slots, cues, { maxShift = MAX_SHIFT_S } = {}) {
  if (!slots || slots.length * BIN_S < MIN_HEARD_S) return { ok: false, reason: "listening" };
  const levels = slots.map((s) => s.db).filter(Number.isFinite);
  const sorted = [...levels].sort((a, b) => a - b);
  const lo = percentile(sorted, 0.2);
  const hi = percentile(sorted, 0.92);
  if (!(hi - lo > 3)) return { ok: false, reason: "quiet" };

  // Speech strength 0..1 for each slot heard.
  const heard = slots.map((s) => ({
    slot: s.slot,
    v: Math.min(1, Math.max(0, (s.db - lo) / (hi - lo)))
  }));
  const shiftSlots = Math.round(maxShift / BIN_S);
  const first = heard[0].slot - shiftSlots - 1;
  const last = heard[heard.length - 1].slot + shiftSlots + 1;

  // Which slots of the subtitle file have a line showing.
  const on = new Uint8Array(last - first + 1);
  let cuesNear = 0;
  for (const cue of cues || []) {
    const start = Number(cue.start);
    const end = Number(cue.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 20)
      continue;
    const a = Math.max(first, Math.ceil(start / BIN_S));
    const b = Math.min(last, Math.floor(end / BIN_S));
    if (b < a) continue;
    cuesNear += 1;
    for (let s = a; s <= b; s += 1) on[s - first] = 1;
  }
  if (cuesNear < MIN_CUES) return { ok: false, reason: "few-lines" };

  // Both patterns lose their slow swell (a talky scene against a quiet one
  // matches at almost any shift): only the ups and downs within a few
  // seconds count, which is where lines start and stop.
  const smooth = Math.round(SMOOTH_S / BIN_S);
  const prefix = new Float64Array(on.length + 1);
  for (let i = 0; i < on.length; i += 1) prefix[i + 1] = prefix[i] + on[i];
  const lineLevel = new Float64Array(on.length);
  for (let i = 0; i < on.length; i += 1) {
    const a = Math.max(0, i - smooth);
    const b = Math.min(on.length - 1, i + smooth);
    lineLevel[i] = on[i] - (prefix[b + 1] - prefix[a]) / (b - a + 1);
  }
  // The same for the speech, over the slots heard near each one.
  const speech = new Float64Array(heard.length);
  {
    let a = 0;
    let b = 0;
    let sum = 0;
    for (let i = 0; i < heard.length; i += 1) {
      while (b < heard.length && heard[b].slot <= heard[i].slot + smooth) sum += heard[b++].v;
      while (heard[a].slot < heard[i].slot - smooth) sum -= heard[a++].v;
      speech[i] = heard[i].v - sum / (b - a);
    }
  }
  let speechEnergy = 0;
  for (const v of speech) speechEnergy += v * v;
  if (speechEnergy <= 0) return { ok: false, reason: "quiet" };

  // Correlation for each shift. A line shown at video time t with delay d
  // comes from file time t - d.
  const scores = new Float64Array(2 * shiftSlots + 1);
  for (let k = -shiftSlots; k <= shiftSlots; k += 1) {
    let dot = 0;
    let lineEnergy = 0;
    for (let i = 0; i < heard.length; i += 1) {
      const c = lineLevel[heard[i].slot - k - first];
      dot += speech[i] * c;
      lineEnergy += c * c;
    }
    scores[k + shiftSlots] = lineEnergy > 0 ? dot / Math.sqrt(speechEnergy * lineEnergy) : 0;
  }

  let best = 0;
  for (let i = 1; i < scores.length; i += 1) if (scores[i] > scores[best]) best = i;
  const near = Math.round(NEIGHBOUR_S / BIN_S);
  let second = -1;
  let mean = 0;
  let count = 0;
  for (let i = 0; i < scores.length; i += 1) {
    if (Math.abs(i - best) <= near) continue;
    if (second < 0 || scores[i] > scores[second]) second = i;
    mean += scores[i];
    count += 1;
  }
  mean /= count || 1;
  let spread = 0;
  for (let i = 0; i < scores.length; i += 1) {
    if (Math.abs(i - best) <= near) continue;
    spread += (scores[i] - mean) ** 2;
  }
  const sd = Math.sqrt(spread / (count || 1)) || 1e-9;
  const score = scores[best];
  const z = (score - mean) / sd;
  const margin = score - (second >= 0 ? scores[second] : 0);
  // Half a slot finer: the middle of the peak's top.
  let delay = (best - shiftSlots) * BIN_S;
  if (best > 0 && best < scores.length - 1) {
    const a = scores[best - 1];
    const b = scores[best];
    const c = scores[best + 1];
    const curve = a - 2 * b + c;
    if (curve < 0) delay += ((0.5 * (a - c)) / curve) * BIN_S;
  }
  delay = Math.round(delay * 20) / 20; // to 0.05 s
  const atEdge = Math.abs(best - shiftSlots) >= shiftSlots - 2;
  const ok = !atEdge && score >= MIN_SCORE && z >= MIN_PEAK_Z && margin >= MIN_MARGIN;
  return {
    ok,
    delay,
    score: Math.round(score * 1000) / 1000,
    z: Math.round(z * 10) / 10,
    margin: Math.round(margin * 1000) / 1000,
    reason: ok ? "matched" : "unsure"
  };
}

// How a delay reads in the player: "On time", "0.75 s earlier", "1.5 s later".
export function describeDelay(delay) {
  const d = Math.round(Number(delay || 0) * 100) / 100;
  if (Math.abs(d) < 0.01) return "On time";
  const amount = `${Math.abs(d)} s`;
  return d < 0 ? `${amount} earlier` : `${amount} later`;
}

// Saved delays, per video and subtitle file: { [key]: { d, auto, at } }.
export const DELAYS_KEY = "nuvioTouch.subtitleDelays";
const MAX_SAVED = 300;

export function delayKey(videoId, subtitleId) {
  return `${videoId || ""}|${subtitleId || ""}`;
}

export function rememberDelay(map, key, delay, auto, now = Date.now()) {
  const next = { ...(map || {}) };
  if (Math.abs(delay) < 0.01 && !auto) delete next[key];
  else next[key] = { d: Math.round(delay * 100) / 100, auto: !!auto, at: now };
  const keys = Object.keys(next);
  if (keys.length > MAX_SAVED) {
    keys
      .sort((a, b) => (next[a].at || 0) - (next[b].at || 0))
      .slice(0, keys.length - MAX_SAVED)
      .forEach((k) => delete next[k]);
  }
  return next;
}
