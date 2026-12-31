// The bytes of uploaded files (G5, D15): <dataDir>/files/<id>, folder 700, files 600. Names never reach the disk: the path is
// the server's random id. An upload is written to a temporary file while it streams in and counted as it arrives, so an
// oversized one is refused part way and nothing partial is kept.
import { createReadStream, createWriteStream, mkdirSync, readdirSync, rmSync, statSync, writeFileSync, type ReadStream } from "node:fs";
import { renameWithRetry } from "./platform.js";
import { randomBytes } from "node:crypto";
import type { Readable } from "node:stream";
import { join } from "node:path";
import { FILE_ID_PATTERN } from "@orcie/contract";

/** How many first bytes are kept for type detection. */
export const HEAD_BYTES = 4096;
const TEMP = /^\.up-[0-9a-f]{16}$/;

export type Received =
  | { ok: true; tmp: string; size: number; head: Uint8Array }
  /** `too_large`: over the per-file cap; `disk_quota`: over what is left of the instance total; `aborted`: the client went away. */
  | { ok: false; code: "too_large" | "disk_quota" | "aborted" };

export interface FileDisk {
  /**
   * `take(n)` claims each chunk's bytes against the instance total (domain/files.ts uploadBudget); false refuses the upload.
   * On a refusal the body is left paused, unread: the caller answers and closes the connection (#83).
   */
  receive(body: Readable, limits: { maxBytes: number; take(n: number): boolean }): Promise<Received>;
  /** Moves a received upload to its id. */
  commit(tmp: string, id: string): void;
  discard(tmp: string): void;
  /** #1794 [automapal-orcie-be-4]: stores bytes already in memory (a guest file let in from quarantine) under its id, through a temporary file. */
  write(id: string, bytes: Uint8Array): void;
  /** The stored bytes, or undefined when the id is not a file id or nothing is stored under it. */
  open(id: string): { stream: ReadStream; size: number } | undefined;
  remove(id: string): void;
  /** #85: the ids of committed files (temporary uploads excluded) whose bytes were last written before `before`. */
  idsOlderThan(before: Date): string[];
}

export function openFileDisk(dataDir: string): FileDisk {
  const dir = join(dataDir, "files");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // An upload a crash or kill cut off leaves its temporary file; none can be in progress at start-up.
  for (const n of readdirSync(dir)) if (TEMP.test(n)) rmSync(join(dir, n), { force: true });
  const pathOf = (id: string) => (FILE_ID_PATTERN.test(id) ? join(dir, id) : undefined);
  return {
    receive(body, { maxBytes, take }) {
      return new Promise<Received>((done) => {
        const tmp = join(dir, `.up-${randomBytes(8).toString("hex")}`);
        const out = createWriteStream(tmp, { flags: "wx", mode: 0o600 });
        const head: Buffer[] = []; let headLen = 0; let size = 0; let settled = false; let ended = false;
        const fail = (code: "too_large" | "disk_quota" | "aborted") => {
          if (settled) return; settled = true;
          body.unpipe?.(out); body.removeAllListeners("data"); body.pause(); // the caller answers and closes (#83); nothing more is read here
          // The file may still be opening (the stream opens it asynchronously): remove it again once the stream has closed.
          out.once("close", () => rmSync(tmp, { force: true })); out.destroy(); rmSync(tmp, { force: true });
          done({ ok: false, code });
        };
        body.on("data", (c: Buffer) => {
          if (settled) return;
          size += c.length;
          if (size > maxBytes) return fail("too_large");
          if (!take(c.length)) return fail("disk_quota");
          if (headLen < HEAD_BYTES) { const part = c.subarray(0, HEAD_BYTES - headLen); head.push(part); headLen += part.length; }
          if (!out.write(c)) { body.pause(); out.once("drain", () => body.resume()); }
        });
        body.on("end", () => {
          ended = true;
          if (settled) return;
          out.end(() => { if (settled) return; settled = true; done({ ok: true, tmp, size, head: Buffer.concat(head) }); });
        });
        body.on("error", () => fail("aborted"));
        // Closed before its end: cut off. A request says so with `complete`; any other stream (D63: a file pulled from an agent's
        // container) by never having ended.
        body.on("close", () => { if (!settled && !ended && !(body as Readable & { complete?: boolean }).complete) fail("aborted"); });
        out.on("error", () => fail("aborted"));
      });
    },
    commit(tmp, id) {
      const p = pathOf(id);
      if (!p) throw new Error("not a file id");
      renameWithRetry(tmp, p);
    },
    write(id, bytes) {
      const p = pathOf(id);
      if (!p) throw new Error("not a file id");
      const tmp = join(dir, `.up-${randomBytes(8).toString("hex")}`);
      try { writeFileSync(tmp, bytes, { flag: "wx", mode: 0o600 }); renameWithRetry(tmp, p); } catch (e) { rmSync(tmp, { force: true }); throw e; }
    },
    discard(tmp) { if (TEMP.test(tmp.slice(dir.length + 1))) rmSync(tmp, { force: true }); },
    open(id) {
      const p = pathOf(id);
      if (!p) return undefined;
      try { const st = statSync(p); if (!st.isFile()) return undefined; return { stream: createReadStream(p), size: st.size }; } catch { return undefined; }
    },
    remove(id) { const p = pathOf(id); if (p) rmSync(p, { force: true }); },
    idsOlderThan(before) {
      const out: string[] = [];
      for (const n of readdirSync(dir)) {
        if (!FILE_ID_PATTERN.test(n)) continue;
        try { const st = statSync(join(dir, n)); if (st.isFile() && st.mtimeMs < before.getTime()) out.push(n); } catch { /* removed meanwhile */ }
      }
      return out;
    },
  };
}
