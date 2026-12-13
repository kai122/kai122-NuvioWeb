// Pure helpers for services/companionSync.js (tested in Node, see
// scripts/touch/companionSync.test.mjs).

// Joins two "id -> time" maps: the later time wins.
export function laterTimes(local, remote) {
  const out = { ...(local || {}) };
  let changed = false;
  for (const [k, v] of Object.entries(remote || {})) {
    const t = Number(v) || 0;
    if (t > (Number(out[k]) || 0)) {
      out[k] = t;
      changed = true;
    }
  }
  return { value: out, changed };
}

// Joins two id lists, keeping the local order first.
export function joinLists(local, remote, max = 500) {
  const list = Array.isArray(local) ? [...local] : [];
  const have = new Set(list);
  let changed = false;
  for (const id of Array.isArray(remote) ? remote : []) {
    if (typeof id !== "string" || have.has(id)) continue;
    list.push(id);
    have.add(id);
    changed = true;
  }
  return { value: list.slice(0, max), changed };
}

// The other devices' watch logs from the server's answer, by device id.
export function otherLogs(devices, ownDevice) {
  const out = {};
  for (const [id, d] of Object.entries(devices || {})) {
    if (id === ownDevice || !d?.log || d.log.v !== 1) continue;
    out[id] = d.log;
  }
  return out;
}
