// Fills the service worker's FILES list with every file the touch app needs,
// so the Home Screen app opens with no internet (to watch downloads).
// Used by the Pages deploy: node scripts/touch/sw-files.mjs dist/app
import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Files outside app/ that the app shows (icons and the logo).
const SHARED = [
  "../assets/pwa/icon-192.png",
  "../assets/pwa/icon-512.png",
  "../assets/pwa/apple-touch-icon.png",
  "../assets/brand/app_logo_wordmark.png"
];
// Not needed offline: the worker itself, launch images (iPadOS keeps its own
// copy), and notes or licences.
const SKIP = /^(sw\.js|splash\/.*|.*\.(md|txt)|.*LICENSE.*)$/i;

export function appFiles(appDir) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else {
        const rel = relative(appDir, path).split(sep).join("/");
        if (!SKIP.test(rel)) out.push(rel);
      }
    }
  };
  walk(appDir);
  return [...out, ...SHARED];
}

export function withFiles(swSource, files) {
  const marker = "const FILES = [];";
  if (!swSource.includes(marker)) throw new Error("sw.js has no FILES list to fill");
  return swSource.replace(marker, `const FILES = ${JSON.stringify(files)};`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const appDir = process.argv[2];
  if (!appDir) throw new Error("Usage: node scripts/touch/sw-files.mjs <app folder>");
  const swPath = join(appDir, "sw.js");
  const files = appFiles(appDir);
  writeFileSync(swPath, withFiles(readFileSync(swPath, "utf8"), files));
  console.log(`Service worker will save ${files.length} files for offline.`);
}
