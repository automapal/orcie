// Downloads for the browser sidecar (#568, agent-browser.md "Downloads"). Pure of CDP and Chromium: the caller passes the
// events and a `cancel(guid)` function. Chromium is told "allowAndName", so a file is written as `<dir>/<guid>`; this module
// refuses it over the per-file cap, or renames a finished one to a safe basename. It never touches the agent's storage: the
// server copies finished files out of `dir` (hand-off) and removes them.
import { existsSync, renameSync, rmSync, statSync } from "node:fs";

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
