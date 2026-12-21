// #568: hands finished browser downloads from the sidecar to the agent's own storage. The sidecar lists, reads in chunks and drops
// (control commands); the agent service writes (`PUT /downloads/<name>`) and re-checks the cap and quota on every write. The bytes
// are only hashed here, never parsed. A file is dropped from the sidecar only after the put succeeded or was refused.
import { createHash } from "node:crypto";

const CHUNK = 2 * 1024 * 1024;
const MB = 1024 * 1024;

export type PutResult = { ok: true } | { ok: false; code: string; error: string };
export interface PumpPorts {
  control(agentId: string, cmd: Record<string, unknown>, ms?: number): Promise<Record<string, unknown> | undefined>;
  /** Writes to the agent's downloads folder. Throws when the agent service can't be reached (the file then stays for the next pump). */
  put(agentId: string, name: string, bytes: Buffer, maxBytes: number): Promise<PutResult>;
  record(agentId: string, f: { name: string; size: number; sha256: string }): void;
  audit(kind: "browser.download_saved" | "browser.download_refused", agentId: string, detail: string): void;
  /** Tells the agent (its next turn). */
  tell(agentId: string, text: string): void;
  maxBytes(): number;
  chunk?: number;
}
export interface DownloadPump { run(agentId: string): Promise<void> }

export function humanSize(n: number): string {
  return n < 1024 ? `${n} B` : n < MB ? `${(n / 1024).toFixed(1)} KB` : `${(n / MB).toFixed(1)} MB`;
}
const capText = (max: number) => `over the ${Math.floor(max / MB)} MB per-file cap`;

export function createDownloadPump(p: PumpPorts): DownloadPump {
  const chain = new Map<string, Promise<void>>();
  const refuse = (agentId: string, name: string, why: string) => {
    p.audit("browser.download_refused", agentId, `${name}: ${why}`);
    p.tell(agentId, `download ${name} refused: ${why}`);
  };
  async function once(agentId: string): Promise<void> {
    const max = p.maxBytes(); const chunk = p.chunk ?? CHUNK;
    const l = await p.control(agentId, { cmd: "downloads" }, 15_000);
    if (!l) return;
    for (const r of Array.isArray(l["refused"]) ? (l["refused"] as Array<Record<string, unknown>>) : []) {
      if (typeof r["name"] === "string") refuse(agentId, r["name"], capText(typeof r["maxBytes"] === "number" ? r["maxBytes"] : max));
    }
    const drop = (name: string) => p.control(agentId, { cmd: "download_drop", name }, 15_000);
    for (const f of Array.isArray(l["files"]) ? (l["files"] as Array<Record<string, unknown>>) : []) {
      const name = f["name"]; const size = f["size"];
      if (typeof name !== "string" || typeof size !== "number") continue;
      if (size > max) { await drop(name); refuse(agentId, name, capText(max)); continue; }
      const parts: Buffer[] = []; let off = 0; let ok = true;
      for (;;) {
        const c = await p.control(agentId, { cmd: "download_read", name, offset: off, len: chunk }, 30_000);
        if (!c || typeof c["data"] !== "string") { ok = false; break; }
        const b = Buffer.from(c["data"], "base64"); parts.push(b); off += b.length;
        if (c["done"] === true) break;
        if (b.length === 0 || off > max) { ok = false; break; }
      }
      if (!ok) continue; // left in the sidecar for the next pump
      const bytes = Buffer.concat(parts);
      let res: PutResult;
      try { res = await p.put(agentId, name, bytes, max); } catch { continue; }
      if (res.ok) {
        await drop(name);
        p.record(agentId, { name, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
        p.audit("browser.download_saved", agentId, `${name} ${bytes.length}`);
        p.tell(agentId, `saved downloads/${name} (${humanSize(bytes.length)})`);
      } else {
        await drop(name);
        refuse(agentId, name, res.error);
      }
    }
  }
  return {
    run(agentId) {
      const next = (chain.get(agentId) ?? Promise.resolve()).then(() => once(agentId)).catch(() => undefined);
      chain.set(agentId, next);
      void next.finally(() => { if (chain.get(agentId) === next) chain.delete(agentId); });
      return next;
    },
  };
}
