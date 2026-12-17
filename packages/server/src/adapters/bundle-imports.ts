// D131 slice 3: the imports in progress (design § Routes, § Import checks 1). One record per uploaded bundle, in memory only:
// the file under <data>/imports/<id>/bundle, after a preview its decrypted folder next to it (0700) and the derived vault key
// (memory, never disk; QA's condition), bound to the import and the owner session that previewed. Everything under
// <data>/imports is deleted at start-up, on apply, on delete and an hour after the upload. Author: automapal-backend-dev.
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, lstatSync, mkdirSync, readdirSync, rmSync, statfsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { BUNDLE_MAX_BYTES, UNPACKED_MAX_BYTES, type ImportFailure, type ImportPreview, type ImportResult } from "@orcie/contract";
import { unpack } from "../domain/bundle-archive.js";
import { BundleError, readBundle } from "../domain/bundle-format.js";
import { applyImport, ImportRefused, planImport, type ImportHost } from "./bundle-import.js";

export const IMPORT_KEEP_MS = 60 * 60_000;
export const IMPORT_ATTEMPTS = { max: 5, windowMs: 10 * 60_000 } as const;

interface Rec {
  id: string; dir: string; uploadedAt: number;
  attempts: number[];
  previewed?: { sessionKey: string; folderHash: string; vaultKey: Buffer; preview: ImportPreview };
  busy: boolean;
}

export type ImportOutcome<T> = { ok: true; value: T } | { ok: false; status: number; code: ImportFailure | "not_found" | "not_previewed" | "other_session" | "busy" | "changed" };

/** Paths, types, sizes and change times of everything under `root`: changes when anything in the decrypted folder does. */
function folderHash(root: string): string {
  const h = createHash("sha256");
  const go = (rel: string) => {
    for (const n of readdirSync(join(root, rel)).sort()) {
      const r = rel ? `${rel}/${n}` : n, st = lstatSync(join(root, r), { bigint: true });
      h.update(`${r}\0${st.mode}\0${st.size}\0${st.mtimeNs}\0${st.ctimeNs}\0${st.ino}\n`);
      if (st.isDirectory()) go(r);
    }
  };
  go("");
  return h.digest("hex");
}

export function createImports(o: { dataDir: string; workspaceId: string; now: () => number }) {
  const root = join(o.dataDir, "imports");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const recs = new Map<string, Rec>();
  const drop = (r: Rec) => { r.previewed?.vaultKey.fill(0); rmSync(r.dir, { recursive: true, force: true }); recs.delete(r.id); };
  const sweep = () => { const now = o.now(); for (const r of recs.values()) if (!r.busy && now - r.uploadedAt >= IMPORT_KEEP_MS) drop(r); };
  const get = (id: string) => { sweep(); return recs.get(id); };

  return {
    /** The request body, streamed to disk, at most BUNDLE_MAX_BYTES (or `max`, for tests). */
    async receive(req: IncomingMessage, max = BUNDLE_MAX_BYTES): Promise<ImportOutcome<{ id: string }>> {
      sweep();
      const id = randomBytes(16).toString("base64url"), dir = join(root, id);
      mkdirSync(dir, { mode: 0o700 });
      const w = createWriteStream(join(dir, "bundle"), { flags: "wx", mode: 0o600 });
      let n = 0;
      const ok = await new Promise<boolean | "too_large">((resolve) => {
        req.on("data", (c: Buffer) => { n += c.length; if (n > max) { req.removeAllListeners("data"); resolve("too_large"); return; } if (!w.write(c)) { req.pause(); w.once("drain", () => req.resume()); } });
        req.on("end", () => resolve(true));
        req.on("error", () => resolve(false));
        req.on("aborted", () => resolve(false));
      });
      await new Promise<void>((r) => w.end(() => r()));
      if (ok !== true) { rmSync(dir, { recursive: true, force: true }); return { ok: false, status: ok === "too_large" ? 413 : 400, code: ok === "too_large" ? "too_large" : "not_a_bundle" }; }
      recs.set(id, { id, dir, uploadedAt: o.now(), attempts: [], busy: false });
      return { ok: true, value: { id } };
    },

    /** Decrypts and checks the whole bundle into a fresh folder; nothing is written outside <data>/imports. */
    async preview(id: string, passphrase: string, sessionKey: string, host: Omit<ImportHost, "now">): Promise<ImportOutcome<ImportPreview>> {
      const r = get(id);
      if (!r) return { ok: false, status: 404, code: "not_found" };
      if (r.busy) return { ok: false, status: 409, code: "busy" };
      const now = o.now();
      r.attempts = r.attempts.filter((t) => now - t < IMPORT_ATTEMPTS.windowMs);
      if (r.attempts.length >= IMPORT_ATTEMPTS.max) return { ok: false, status: 429, code: "too_many_attempts" };
      r.busy = true;
      const out = join(r.dir, "x");
      try {
        r.previewed?.vaultKey.fill(0); delete r.previewed;
        rmSync(out, { recursive: true, force: true });
        mkdirSync(out, { mode: 0o700 });
        // Free disk: the unpacked total may use what is free less a tenth; over that is disk_full, over the cap too_large.
        const fs = statfsSync(r.dir), free = Number(fs.bavail) * Number(fs.bsize), cap = Math.floor(free / 1.1);
        let b: Awaited<ReturnType<typeof readBundle>>;
        try { b = await readBundle(passphrase, createReadStream(join(r.dir, "bundle"))); }
        catch (e) { if (e instanceof BundleError && e.code === "wrong_passphrase_or_damaged") r.attempts.push(now); throw e; }
        if (b.header.scope !== "agents" || b.header.includes.browser || b.header.includes.vault) { b.keys.stream.fill(0); b.keys.vault.fill(0); return { ok: false, status: 400, code: "bad_entry" }; }
        // The stream key is used while the records are read, then zeroed; only the vault key is kept (slice 4 needs it at apply).
        try { await unpack(b.plain, out, { maxTotal: Math.min(UNPACKED_MAX_BYTES, cap) }); }
        catch (e) {
          b.keys.stream.fill(0);
          b.keys.vault.fill(0);
          if (e instanceof BundleError && e.code === "wrong_passphrase_or_damaged") r.attempts.push(now);
          if (e instanceof BundleError && e.code === "too_large" && cap < UNPACKED_MAX_BYTES) throw new BundleError("disk_full");
          throw e;
        }
        b.keys.stream.fill(0);
        let plan;
        try { plan = planImport(o.dataDir, o.workspaceId, out, { ...host, now: new Date(now) }); }
        catch (e) { b.keys.vault.fill(0); throw e; }
        const preview: ImportPreview = { id, ...plan.preview };
        r.previewed = { sessionKey, folderHash: folderHash(out), vaultKey: b.keys.vault, preview };
        return { ok: true, value: preview };
      } catch (e) {
        rmSync(out, { recursive: true, force: true });
        const code = e instanceof BundleError ? e.code : e instanceof ImportRefused ? e.code : undefined;
        if (code) return { ok: false, status: code === "disk_full" ? 507 : code === "too_large" ? 413 : 400, code };
        throw e;
      } finally { r.busy = false; }
    },

    /** Applies what the same session previewed, if the decrypted folder is as it was then. The rows are checked again. */
    apply(id: string, sessionKey: string, host: Omit<ImportHost, "now">): ImportOutcome<ImportResult & { idMap: Array<[string, string]> }> {
      const r = get(id);
      if (!r) return { ok: false, status: 404, code: "not_found" };
      if (r.busy) return { ok: false, status: 409, code: "busy" };
      if (!r.previewed) return { ok: false, status: 409, code: "not_previewed" };
      if (r.previewed.sessionKey !== sessionKey) return { ok: false, status: 403, code: "other_session" };
      const out = join(r.dir, "x");
      if (folderHash(out) !== r.previewed.folderHash) { drop(r); return { ok: false, status: 409, code: "changed" }; }
      r.busy = true;
      try {
        const now = new Date(o.now());
        const plan = planImport(o.dataDir, o.workspaceId, out, { ...host, now });
        applyImport(o.dataDir, o.workspaceId, plan, now);
        return { ok: true, value: { agents: plan.result.agents, rooms: 0, messages: plan.result.messages, vaultEntries: 0, schedulesPaused: plan.result.schedulesPaused,
          idMap: plan.result.agents.map((a) => [a.sourceId, a.id]) } };
      } catch (e) {
        if (e instanceof ImportRefused) return { ok: false, status: 400, code: e.code };
        throw e;
      } finally { r.busy = false; drop(r); }
    },

    delete(id: string): ImportOutcome<{ ok: true }> {
      const r = get(id);
      if (!r) return { ok: false, status: 404, code: "not_found" };
      if (r.busy) return { ok: false, status: 409, code: "busy" };
      drop(r);
      return { ok: true, value: { ok: true } };
    },
  };
}
