// Saves one video file into the app's private storage on this device (the
// Origin Private File System), piece by piece, so it can play with no
// internet. Runs off the main thread because Safari only allows fast,
// direct file writes (createSyncAccessHandle) inside a worker.
//
// A download that stops part-way (the app was closed, the connection
// dropped) carries on from where it stopped, by asking the server for the
// rest of the file only.
//
// It also reads which video format the file holds as soon as its first
// megabytes are in. A format this device can't play (`block`, e.g. AV1 on
// most iPads) stops the download straight away, and the file is emptied, so
// nothing is saved that won't play offline.
//
// Messages in:  { type: "start", id, urls: [direct, relayed?], block?: ["av1"] }, { type: "stop" }
// Messages out: { type: "progress" | "done" | "stopped" | "error", id, ... }
import {
  totalFromResponse,
  rangeStart,
  containerOf,
  videoCodecOf,
  codecName,
  MIN_VIDEO_BYTES
} from "./downloadsCore.js";
import { deviceLabel } from "./castCore.js";

// What to call this device in messages ("iPad", "phone", ...). Workers have
// navigator too.
function thisDevice() {
  try {
    const nav = typeof navigator === "undefined" ? null : navigator;
    return deviceLabel(nav?.userAgent, false, nav?.maxTouchPoints);
  } catch (_) {
    return "device";
  }
}

const PROGRESS_EVERY_MS = 400;
const FLUSH_EVERY_BYTES = 32 * 1024 * 1024;
// How much of the file to read to find its video format: the start (MKV's
// track list, or an MP4 with its index first), and for an MP4 whose index
// comes last, the end once it's all in.
const HEAD_BYTES = 2 * 1024 * 1024;
const TAIL_BYTES = 32 * 1024 * 1024;

// The video format in the saved part of the file ("" when it doesn't say yet).
function savedCodec(handle, size, { tail = false } = {}) {
  const head = new Uint8Array(Math.min(size, HEAD_BYTES));
  handle.read(head, { at: 0 });
  const codec = videoCodecOf(head);
  if (codec || !tail || containerOf(head) !== "mp4" || size <= head.length) return codec;
  const length = Math.min(size - head.length, TAIL_BYTES);
  const end = new Uint8Array(length);
  handle.read(end, { at: size - length });
  return videoCodecOf(end);
}

let controller = null;
let current = null;

const send = (message) => self.postMessage(message);

async function folder() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle("downloads", { create: true });
}

class DownloadError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // "network" (try again later), "space", "link", "notvideo", "status", "storage", "codec"
  }
}

function wontPlay(handle, codec) {
  handle.truncate(0);
  handle.flush();
  return Object.assign(
    new DownloadError(
      "codec",
      `This source's video is ${codecName(codec)}, which this device can't play.`
    ),
    { codec }
  );
}

// Opens the link, from `offset` on. Tries each address in turn: the direct
// link first, then the stream relay for hosts that don't let the app read
// their files.
async function open(urls, offset, signal) {
  let lastError = null;
  for (const url of urls) {
    if (!url) continue;
    try {
      const response = await fetch(url, {
        signal,
        credentials: "omit",
        cache: "no-store",
        headers: offset > 0 ? { Range: `bytes=${offset}-` } : {}
      });
      if (response.status === 416 && offset > 0) return { response, url, complete: true }; // nothing left to fetch
      if (!response.ok) {
        lastError = new DownloadError(
          response.status === 403 || response.status === 404 || response.status === 410
            ? "link"
            : "network",
          response.status === 403 || response.status === 404 || response.status === 410
            ? "The link no longer works. Pick the source again."
            : `The server answered ${response.status}.`
        );
        continue;
      }
      const type = response.headers.get("content-type") || "";
      if (/^(text\/|application\/json)/i.test(type)) {
        response.body?.cancel().catch(() => {});
        lastError = new DownloadError("notvideo", "This source sent a web page, not a video.");
        continue;
      }
      return { response, url, complete: false };
    } catch (error) {
      if (signal.aborted) throw error;
      // A fetch that fails outright is either no internet or a host that
      // doesn't allow it (CORS); the next address may work.
      lastError = new DownloadError("network", "Couldn't reach the source.");
    }
  }
  throw lastError || new DownloadError("network", "Couldn't reach the source.");
}

function headOf(handle) {
  const head = new Uint8Array(16);
  handle.read(head, { at: 0 });
  return head;
}

async function run({ id, urls, block = [] }) {
  controller = new AbortController();
  const { signal } = controller;
  current = id;
  let handle = null;
  try {
    const dir = await folder();
    const file = await dir.getFileHandle(`${id}.video`, { create: true });
    try {
      handle = await file.createSyncAccessHandle();
    } catch (_) {
      throw new DownloadError(
        "storage",
        `This ${thisDevice()}'s browser can't save files for the app.`
      );
    }
    let offset = handle.getSize();
    let codec = "";
    let headChecked = false;
    // Reads the format once the first megabytes are saved, and once more at
    // the end (`final`) if they didn't say (an MP4 with its index last).
    const check = (final = false) => {
      if (!final) {
        if (headChecked || offset < HEAD_BYTES) return;
        headChecked = true;
      } else if (codec) return;
      codec = savedCodec(handle, offset, { tail: final });
      if (codec && block.includes(codec)) throw wontPlay(handle, codec);
    };
    check();
    const opened = await open(urls, offset, signal);
    let { response } = opened;
    let total = 0;
    if (opened.complete) {
      total = offset;
    } else {
      if (response.status === 206) {
        const start = rangeStart(response.headers.get("content-range"));
        if (start >= 0 && start !== offset) {
          // The server started somewhere else: start the file again.
          response.body?.cancel().catch(() => {});
          handle.truncate(0);
          offset = 0;
          codec = "";
          headChecked = false;
          ({ response } = await open(urls, 0, signal));
        }
      } else if (offset > 0) {
        // No resume support: the whole file is coming again.
        handle.truncate(0);
        offset = 0;
        codec = "";
        headChecked = false;
      }
      total = totalFromResponse(
        response.status,
        response.headers.get("content-range"),
        response.headers.get("content-length"),
        offset
      );
      if (total && total < MIN_VIDEO_BYTES) {
        response.body?.cancel().catch(() => {});
        throw new DownloadError(
          "status",
          "This source sent a short message clip, not the video. It may still be getting ready: try again later or pick another source."
        );
      }
      send({
        type: "progress",
        id,
        received: offset,
        total,
        via: opened.url === urls[0] ? "direct" : "relay"
      });
      const reader = response.body.getReader();
      let lastPost = 0;
      let sinceFlush = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        try {
          handle.write(value, { at: offset });
        } catch (error) {
          if (error?.name === "QuotaExceededError")
            throw new DownloadError(
              "space",
              `There's no more room on this ${thisDevice()} for downloads.`
            );
          throw error;
        }
        offset += value.byteLength;
        sinceFlush += value.byteLength;
        if (!headChecked && offset >= HEAD_BYTES) {
          try {
            check();
          } catch (error) {
            reader.cancel().catch(() => {});
            throw error;
          }
        }
        if (sinceFlush >= FLUSH_EVERY_BYTES) {
          handle.flush();
          sinceFlush = 0;
        }
        const now = Date.now();
        if (now - lastPost >= PROGRESS_EVERY_MS) {
          lastPost = now;
          send({ type: "progress", id, received: offset, total });
        }
      }
      handle.flush();
      if (total && offset < total)
        throw new DownloadError("network", "The connection dropped before the end.");
      total = offset;
    }
    if (total < MIN_VIDEO_BYTES)
      throw new DownloadError(
        "status",
        "This source sent a short message clip, not the video. Try again later or pick another source."
      );
    offset = total;
    check(true);
    const head = headOf(handle);
    handle.close();
    handle = null;
    send({
      type: "done",
      id,
      total,
      container: containerOf(head),
      codec
    });
  } catch (error) {
    if (handle) {
      try {
        handle.flush();
        handle.close();
      } catch (_) {
        /* ignore */
      }
      handle = null;
    }
    if (signal.aborted) {
      send({ type: "stopped", id });
    } else {
      send({
        type: "error",
        id,
        kind: error?.kind || "network",
        codec: error?.codec || "",
        message:
          error instanceof DownloadError
            ? error.message
            : "The download stopped. It will carry on when you try again."
      });
    }
  } finally {
    if (current === id) {
      current = null;
      controller = null;
    }
  }
}

self.addEventListener("message", (event) => {
  const message = event.data || {};
  if (message.type === "start") {
    if (current) return; // one at a time; the page waits for "done"/"stopped"/"error"
    run(message);
  } else if (message.type === "stop") {
    controller?.abort();
  }
});
