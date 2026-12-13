// Tests for the download worker (run with: node --test scripts/touch), with a
// local server standing in for the video host and an in-memory stand-in for
// the iPad's private file storage.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

// --- In-memory private storage ---------------------------------------------------
const files = new Map(); // name -> Uint8Array
function syncHandle(name) {
  let data = files.get(name) || new Uint8Array(0);
  const grow = (size) => {
    if (size <= data.length) return;
    const next = new Uint8Array(size);
    next.set(data);
    data = next;
  };
  return {
    getSize: () => data.length,
    write(chunk, { at }) {
      grow(at + chunk.byteLength);
      data.set(chunk, at);
      return chunk.byteLength;
    },
    read(buffer, { at }) {
      const part = data.subarray(at, at + buffer.length);
      buffer.set(part);
      return part.length;
    },
    truncate(size) {
      data = data.slice(0, size);
    },
    flush() {
      files.set(name, data);
    },
    close() {
      files.set(name, data);
    }
  };
}
const directory = {
  getDirectoryHandle: async () => directory,
  getFileHandle: async (name) => ({ createSyncAccessHandle: async () => syncHandle(name) })
};
Object.defineProperty(globalThis.navigator, "storage", {
  value: { getDirectory: async () => directory },
  configurable: true
});

// --- Worker globals ----------------------------------------------------------------
const listeners = [];
let onPost = () => {};
globalThis.self = {
  postMessage: (message) => onPost(message),
  addEventListener: (type, fn) => type === "message" && listeners.push(fn)
};
await import("../../app/js/downloadWorker.js");

function download(id, urls) {
  return new Promise((resolve) => {
    const progress = [];
    onPost = (message) => {
      if (message.type === "progress") progress.push(message);
      else resolve({ ...message, progress });
    };
    listeners.forEach((fn) => fn({ data: { type: "start", id, urls } }));
  });
}

// --- A video host ------------------------------------------------------------------
const SIZE = 26 * 1024 * 1024;
const video = new Uint8Array(SIZE);
video.set([0x1a, 0x45, 0xdf, 0xa3]);
for (let i = 4; i < SIZE; i += 4096) video[i] = i % 251;

let options = {};
const server = http.createServer((req, res) => {
  if (req.url.startsWith("/page")) {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<html>sign in</html>");
    return;
  }
  if (req.url.startsWith("/gone")) {
    res.writeHead(410);
    res.end();
    return;
  }
  if (req.url.startsWith("/clip")) {
    res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": 1000 });
    res.end(Buffer.alloc(1000));
    return;
  }
  const range = /bytes=(\d+)-/.exec(req.headers.range || "");
  const start = range && !options.noRanges ? Number(range[1]) : 0;
  const body = video.subarray(start);
  const headers = { "Content-Type": "video/x-matroska", "Content-Length": body.length };
  if (start) headers["Content-Range"] = `bytes ${start}-${SIZE - 1}/${SIZE}`;
  res.writeHead(start ? 206 : 200, headers);
  if (options.cutAfter && !start) {
    // Send part of it, then drop the connection.
    res.write(Buffer.from(body.subarray(0, options.cutAfter)), () => res.destroy());
    return;
  }
  res.end(Buffer.from(body));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

test("downloads a whole file and recognises an MKV", async () => {
  options = {};
  const result = await download("a", [`${base}/v.mkv`]);
  assert.equal(result.type, "done");
  assert.equal(result.total, SIZE);
  assert.equal(result.container, "mkv");
  assert.deepEqual(files.get("a.video"), video);
});

test("a dropped connection carries on from where it stopped", async () => {
  options = { cutAfter: 5 * 1024 * 1024 };
  const first = await download("b", [`${base}/v.mkv`]);
  assert.equal(first.type, "error");
  assert.equal(first.kind, "network");
  const saved = files.get("b.video").length;
  assert.ok(saved > 0 && saved < SIZE);
  options = {};
  const second = await download("b", [`${base}/v.mkv`]);
  assert.equal(second.type, "done");
  assert.equal(second.progress[0].received, saved); // resumed, not restarted
  assert.deepEqual(files.get("b.video"), video);
});

test("a host without resume support sends the file again from the start", async () => {
  options = { cutAfter: 3 * 1024 * 1024 };
  await download("c", [`${base}/v.mkv`]);
  options = { noRanges: true };
  const result = await download("c", [`${base}/v.mkv`]);
  assert.equal(result.type, "done");
  assert.deepEqual(files.get("c.video"), video);
});

test("falls back to the next address when the first can't be reached", async () => {
  options = {};
  const result = await download("d", ["http://127.0.0.1:1/nothing", `${base}/v.mkv`]);
  assert.equal(result.type, "done");
  assert.equal(result.progress[0].via, "relay");
});

test("web pages, dead links and status clips are refused", async () => {
  options = {};
  const page = await download("e", [`${base}/page`]);
  assert.equal(page.kind, "notvideo");
  const gone = await download("f", [`${base}/gone`]);
  assert.equal(gone.kind, "link");
  const clip = await download("g", [`${base}/clip`]);
  assert.equal(clip.kind, "status");
});
