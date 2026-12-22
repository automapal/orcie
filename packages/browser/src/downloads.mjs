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

/** A download's URL as reported: http(s) only, at most 2000 characters (data: and blob: URLs are not reported). */
const reportUrl = (u) => (typeof u === "string" && u.length <= 2000 && /^https?:\/\//i.test(u) ? u : undefined);

/**
 * @param {{ dir: string, partDir?: string, maxBytes: number, cancel: (guid: string) => unknown, onSaved: (f: {name: string, size: number, url?: string}) => void,
 *           onRefused: (f: {name: string, reason: "over_cap", maxBytes: number, url?: string, size?: number}) => void }} o
 */
export function createDownloads(o) {
  const live = new Map(); // guid -> { name, url, max }
  const refused = new Set();
  const taken = new Set();
  const urls = new Map(); // saved name -> url, for the server's listing (#633)
  let maxBytes = o.maxBytes;
  // #633: URLs the owner allowed past the cap, one file each (url -> bytes). The server sets the whole list; a download takes its entry.
  let allow = new Map();
  const partDir = o.partDir ?? o.dir;
  const part = (guid) => `${partDir}/${guid}`;
  const refuse = (guid, d, size) => {
    if (refused.has(guid)) return;
    refused.add(guid); live.delete(guid);
    try { void o.cancel(guid); } catch { /* the browser is gone */ }
    rmSync(part(guid), { force: true }); rmSync(`${part(guid)}.crdownload`, { force: true });
    o.onRefused({ name: d.name, reason: "over_cap", maxBytes: d.max, ...(d.url ? { url: d.url } : {}), ...(size > 0 ? { size } : {}) });
  };
  return {
    /** Browser.downloadWillBegin */
    begin(p) {
      const url = reportUrl(p.url); const granted = url !== undefined ? allow.get(url) : undefined;
      if (granted !== undefined) allow.delete(url);
      live.set(p.guid, { name: safeName(p.suggestedFilename, new Set()), url, max: Math.max(maxBytes, granted ?? 0) });
    },
    /** Browser.downloadProgress */
    progress(p) {
      const d = live.get(p.guid); if (!d) return;
      if (p.state === "canceled") { live.delete(p.guid); rmSync(part(p.guid), { force: true }); return; }
      if ((p.totalBytes ?? 0) > d.max || (p.receivedBytes ?? 0) > d.max) return refuse(p.guid, d, Math.max(p.totalBytes ?? 0, p.receivedBytes ?? 0));
      if (p.state !== "completed") return;
      live.delete(p.guid);
      const from = part(p.guid);
      if (!existsSync(from)) return;
      const size = statSync(from).size;
      if (size > d.max) { rmSync(from, { force: true }); o.onRefused({ name: d.name, reason: "over_cap", maxBytes: d.max, ...(d.url ? { url: d.url } : {}), size }); return; }
      const name = safeName(d.name, taken, (x) => existsSync(`${o.dir}/${x}`)); taken.add(name);
      renameSync(from, `${o.dir}/${name}`);
      if (d.url) urls.set(name, d.url);
      o.onSaved({ name, size, ...(d.url ? { url: d.url } : {}) });
    },
    /** The server removed a file it copied: its name is free again. */
    released(name) { taken.delete(name); urls.delete(name); },
    /** The URL a saved file came from, if it was http(s). */
    urlOf(name) { return urls.get(name); },
    /** #633: the server's cap (bytes) and its one-file allowances, both replacing what was there. Bad values are skipped. */
    limits(cap, list) {
      if (Number.isSafeInteger(cap) && cap >= 1) maxBytes = cap;
      if (Array.isArray(list)) {
        const next = new Map();
        for (const a of list.slice(0, 50)) { const u = reportUrl(a?.url); if (u !== undefined && Number.isSafeInteger(a?.maxBytes) && a.maxBytes >= 1) next.set(u, a.maxBytes); }
        allow = next;
      }
      return { maxBytes, allowed: allow.size };
    },
    get maxBytes() { return maxBytes; },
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
