// Downloads for the browser sidecar (#568, agent-browser.md "Downloads"). Pure of CDP and Chromium: the caller passes the
// events and a `cancel(guid)` function. Chromium is told "allowAndName", so a file is written as `<dir>/<guid>`; this module
// refuses it over the per-file cap, or renames a finished one to a safe basename. It never touches the agent's storage: the
// server copies finished files out of `dir` (hand-off) and removes them.
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs";

export const NAME_MAX = 120;

/** A safe basename: no path, no control characters, no leading dot, at most NAME_MAX chars; `-2`, `-3` ... on a collision. */
export function safeName(raw, taken = new Set(), exists = () => false) {
  let n = String(raw ?? "").replace(/\\/g, "/").split("/").pop() ?? "";
  n = n.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").trim().replace(/^\.+/, "").replace(/\s+/g, " ");
  if (!n) n = "download";
  if (n.length > NAME_MAX) {
    const dot = n.lastIndexOf(".");
    const ext = dot > 0 && n.length - dot <= 16 ? n.slice(dot) : "";
    n = n.slice(0, NAME_MAX - ext.length) + ext;
  }
  const free = (x) => !taken.has(x) && !exists(x);
  if (free(n)) return n;
  const dot = n.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [n.slice(0, dot), n.slice(dot)] : [n, ""];
  for (let i = 2; ; i++) {
    const c = stem.slice(0, NAME_MAX - ext.length - String(i).length - 1) + `-${i}` + ext;
    if (free(c)) return c;
  }
}

/**
 * @param {{ dir: string, partDir?: string, maxBytes: number, cancel: (guid: string) => unknown, onSaved: (f: {name: string, size: number}) => void,
 *           onRefused: (f: {name: string, reason: "over_cap", maxBytes: number}) => void }} o
 */
export function createDownloads(o) {
  const live = new Map(); // guid -> { name }
  const refused = new Set();
  const taken = new Set();
  const partDir = o.partDir ?? o.dir;
  const part = (guid) => `${partDir}/${guid}`;
  const refuse = (guid, name) => {
    if (refused.has(guid)) return;
    refused.add(guid); live.delete(guid);
    try { void o.cancel(guid); } catch { /* the browser is gone */ }
    rmSync(part(guid), { force: true }); rmSync(`${part(guid)}.crdownload`, { force: true });
    o.onRefused({ name, reason: "over_cap", maxBytes: o.maxBytes });
  };
  return {
    /** Browser.downloadWillBegin */
    begin(p) { live.set(p.guid, { name: safeName(p.suggestedFilename, new Set()) }); },
    /** Browser.downloadProgress */
    progress(p) {
      const d = live.get(p.guid); if (!d) return;
      if (p.state === "canceled") { live.delete(p.guid); rmSync(part(p.guid), { force: true }); return; }
      if ((p.totalBytes ?? 0) > o.maxBytes || (p.receivedBytes ?? 0) > o.maxBytes) return refuse(p.guid, d.name);
      if (p.state !== "completed") return;
      live.delete(p.guid);
      const from = part(p.guid);
      if (!existsSync(from)) return;
      const size = statSync(from).size;
      if (size > o.maxBytes) { rmSync(from, { force: true }); o.onRefused({ name: d.name, reason: "over_cap", maxBytes: o.maxBytes }); return; }
      const name = safeName(d.name, taken, (x) => existsSync(`${o.dir}/${x}`)); taken.add(name);
      renameSync(from, `${o.dir}/${name}`);
      o.onSaved({ name, size });
    },
    /** The server removed a file it copied: its name is free again. */
    released(name) { taken.delete(name); },
  };
}

/** One read answers at most this many bytes (base64 on the control line). */
export const CHUNK_MAX = 4 * 1024 * 1024;

/** Finished files the server may take: plain files, no dot entries (`.part`), no folders. */
export function listSaved(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    try { const st = lstatSync(`${dir}/${name}`); if (st.isFile()) out.push({ name, size: st.size }); } catch { /* gone */ }
  }
  return out;
}
/** A name is only good if `listSaved` returns it: that rules out slashes, a leading dot, folders and links. */
const listed = (dir, name) => typeof name === "string" && name !== "" && !name.includes("/") && !name.startsWith(".") && listSaved(dir).some((f) => f.name === name);

export function readSaved(dir, name, offset, len) {
  if (!listed(dir, name)) return { error: "no such download" };
  const off = Math.max(0, Math.floor(Number(offset) || 0)), n = Math.min(CHUNK_MAX, Math.max(1, Math.floor(Number(len) || CHUNK_MAX)));
  const fd = openSync(`${dir}/${name}`, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const size = fstatSync(fd).size, buf = Buffer.alloc(Math.min(n, Math.max(0, size - off)));
    const got = buf.length ? readSync(fd, buf, 0, buf.length, off) : 0;
    return { data: buf.subarray(0, got).toString("base64"), offset: off, size, done: off + got >= size };
  } finally { closeSync(fd); }
}

export function dropSaved(dir, name) {
  if (!listed(dir, name)) return { error: "no such download" };
  unlinkSync(`${dir}/${name}`);
  return { ok: true };
}
