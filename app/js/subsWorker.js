// Reads the subtitles built into a downloaded MKV (see mkvsubs.js), off the
// main thread so the app stays smooth while it reads the file.
//
// Message in:  { type: "extract", id }
// Messages out: { type: "subs", id, tracks: [{ lang, name, forced, isDefault, count, text }],
//                 skipped } | { type: "subs-error", id, message }
import { extractMkvSubtitles, cuesToSrt } from "./mkvsubs.js";

async function fileFor(id) {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle("downloads");
  const handle = await dir.getFileHandle(`${id}.video`);
  return handle.getFile();
}

async function extract(id) {
  const file = await fileFor(id);
  const readAt = async (position, length) =>
    new Uint8Array(await file.slice(position, position + length).arrayBuffer());
  const { tracks, skipped } = await extractMkvSubtitles(readAt, file.size);
  return {
    skipped,
    tracks: tracks.map((t) => ({
      lang: t.lang,
      name: t.name,
      forced: t.forced,
      isDefault: t.isDefault,
      count: t.cues.length,
      text: cuesToSrt(t.cues)
    }))
  };
}

let queue = Promise.resolve();
self.addEventListener("message", (event) => {
  const message = event.data || {};
  if (message.type !== "extract" || !message.id) return;
  const { id } = message;
  queue = queue.then(() =>
    extract(id).then(
      (result) => self.postMessage({ type: "subs", id, ...result }),
      (error) =>
        self.postMessage({
          type: "subs-error",
          id,
          message: String(error?.message || error || "unknown")
        })
    )
  );
});
