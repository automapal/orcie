// D98: the instance's check of another Orcie's name. It fetches `GET {base}/api/v1/names/{name}/statement` and accepts it only through
// `verifyNameStatement`: a key from the root-signed list this instance already holds (re-checked on every use), the name asked for, a live
// lifetime. The answer is the name, the instance id and the raw public key; the caller never sees an unchecked field.
import type { KeyObject } from "node:crypto";
import { liveKeys, verifyKeyList, verifyNameStatement } from "../domain/cloud-signin.js";
import type { NameKey } from "../domain/pairing.js";

export interface NameStatementOptions {
  base: string;
  fetch: typeof fetch;
  root: KeyObject;
  /** The stored, root-signed key list (the cloud client keeps it fresh). */
  keyList(): { token: string } | undefined;
  /** Asks the cloud client for a fresh key list; used once when none is held or no live key checks the statement. */
  refreshKeys(): Promise<void>;
  nowS(): number;
}

const MAX = 8 * 1024;

export function createNameStatement(o: NameStatementOptions): (name: string) => Promise<NameKey | undefined> {
  const keys = () => {
    const h = o.keyList();
    if (!h) return undefined;
    const r = verifyKeyList(h.token, o.root, o.nowS());
    return r.ok ? liveKeys(r.value, o.nowS()) : undefined;
  };
  const fetchToken = async (name: string): Promise<string | undefined> => {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) return undefined;
    try {
      const r = await o.fetch(`${o.base.replace(/\/+$/, "")}/api/v1/names/${name}/statement`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { accept: "application/jose" } });
      if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); return undefined; }
      const t = (await r.text()).trim();
      return t.length > 0 && t.length <= MAX ? t : undefined;
    } catch { return undefined; }
  };
  return async (name) => {
    const token = await fetchToken(name);
    if (!token) return undefined;
    const check = () => { const k = keys(); return k && k.length ? verifyNameStatement(token, { keys: k, name, nowS: o.nowS() }) : undefined; };
    let v = check();
    if (!v || !v.ok) { await o.refreshKeys().catch(() => undefined); v = check(); } // a new signing key may have been published since the list was stored
    if (!v || !v.ok) return undefined;
    const pk = Buffer.from(v.value.publicKey, "base64url");
    if (pk.length !== 32) return undefined;
    return { name: v.value.name, publicKey: pk, instanceId: v.value.instanceId };
  };
}
