import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isValidId } from "@orcie/contract";
import type { CredentialStore } from "../ports.js";

/** One file per credential, mode 600, in `<dataDir>/credentials/<workspace>/<kind>/`, directories 700. */
export function openFileCredentials(dataDir: string, workspaceId: string): CredentialStore {
  if (!isValidId(workspaceId)) throw new Error("invalid workspace id");
  const root = join(dataDir, "credentials", workspaceId);
  const dirFor = (kind: string) => {
    const d = join(root, kind);
    mkdirSync(d, { recursive: true, mode: 0o700 });
    for (const p of [join(dataDir, "credentials"), root, d]) chmodSync(p, 0o700);
    return d;
  };
  const fileFor = (kind: string, name: string) => {
    if (!isValidId(name)) throw new Error("invalid credential name");
    return join(dirFor(kind), name);
  };
  return {
    put(kind, name, secret) {
      const f = fileFor(kind, name);
      const tmp = `${f}.tmp`;
      writeFileSync(tmp, secret, { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, f);
    },
    get(kind, name) {
      const f = fileFor(kind, name);
      if (!existsSync(f)) return undefined;
      if ((statSync(f).mode & 0o077) !== 0) throw new Error("credential file permissions too open");
      return readFileSync(f, "utf8");
    },
    remove(kind, name) {
      const f = fileFor(kind, name);
      if (!existsSync(f)) return false;
      rmSync(f);
      return true;
    },
    list: (kind) => readdirSync(dirFor(kind)).filter((n) => isValidId(n)).sort(),
  };
}
