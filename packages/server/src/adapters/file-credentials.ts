import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, lstatSync, writeFileSync } from "node:fs";
import { hostPlatform, isPrivate, makePrivate, renameWithRetry, type Platform } from "./platform.js";
import { join } from "node:path";
import { isValidId } from "@orcie/contract";
import type { CredentialStore } from "../ports.js";

/** One file per credential, mode 600, in `<dataDir>/credentials/<workspace>/<kind>/`, directories 700 (on Windows: an ACL for this
 * user only, B1 of the Windows audit). */
export function openFileCredentials(dataDir: string, workspaceId: string, platform: Platform = hostPlatform): CredentialStore {
  if (!isValidId(workspaceId)) throw new Error("invalid workspace id");
  const root = join(dataDir, "credentials", workspaceId);
  const KINDS = new Set(["provider", "connector", "agent", "signin"]);
  const pathOf = (kind: string) => {
    if (!KINDS.has(kind)) throw new Error("invalid credential kind");
    return join(root, kind);
  };
  /** Only a write makes the folders (and sets their mode). Reads never create anything: `orcie status` and `orcie up` read here,
   * and a folder made by a `sudo` run would be root-owned, so the server could no longer save a sign-in in it. */
  const dirFor = (kind: string) => {
    const d = pathOf(kind);
    mkdirSync(d, { recursive: true, mode: 0o700 });
    for (const p of [join(dataDir, "credentials"), root, d]) makePrivate(p, platform, { dir: true });
    return d;
  };
  const fileIn = (dir: string, name: string) => {
    if (!isValidId(name)) throw new Error("invalid credential name");
    return join(dir, name);
  };
  return {
    put(kind, name, secret) {
      const f = fileIn(dirFor(kind), name);
      const tmp = `${f}.tmp`;
      writeFileSync(tmp, secret, { mode: 0o600 });
      makePrivate(tmp, platform);
      renameWithRetry(tmp, f);
    },
    get(kind, name) {
      const f = fileIn(pathOf(kind), name);
      let st;
      try { st = lstatSync(f); } catch { return undefined; }
      if (!st.isFile()) throw new Error("credential is not a regular file");
      if (!isPrivate(f, platform, st)) throw new Error("credential file permissions too open");
      return readFileSync(f, "utf8");
    },
    remove(kind, name) {
      const f = fileIn(pathOf(kind), name);
      if (!existsSync(f)) return false;
      rmSync(f);
      return true;
    },
    list: (kind) => {
      const d = pathOf(kind);
      if (!existsSync(d)) return [];
      return readdirSync(d).filter((n) => isValidId(n)).sort();
    },
  };
}
