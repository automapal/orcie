// D98: the instance's check of another Orcie's name. It fetches `GET {base}/api/v1/names/{name}/statement` and accepts it only through
// `verifyNameStatement`: a key from the root-signed list this instance already holds (re-checked on every use), the name asked for, a live
// lifetime. The answer is the name, the instance id and the raw public key; the caller never sees an unchecked field.
import type { KeyObject } from "node:crypto";
import { liveKeys, verifyKeyList, verifyNameStatement } from "../domain/cloud-signin.js";
import { PairingError, type NameKey } from "../domain/pairing.js";

export interface NameStatementOptions {
  base: string;
  fetch: typeof fetch;
  root: KeyObject;
  /** The stored, root-signed key list (the cloud client keeps it fresh). */
  keyList(): { token: string } | undefined;
  /** Asks the cloud client for a fresh key list; used once when none is held or no live key checks the statement. */
  refreshKeys(): Promise<void>;
  nowS(): number;
  /** D92: the cloud's issuer when it isn't the pinned one. */
  issuer?: string;
  /** The abort signal for each statement request; defaults to 10 s. Injected so tests need no real timer. */
  signal?(): AbortSignal;
}

const MAX = 8 * 1024;

export function createNameStatement(o: NameStatementOptions): (name: string) => Promise<NameKey | undefined> {
  const keys = () => {
    const h = o.keyList();
    if (!h) return undefined;
    const r = verifyKeyList(h.token, o.root, o.nowS(), undefined, o.issuer);
    return r.ok ? liveKeys(r.value, o.nowS()) : undefined;
  };
  // 404: the cloud says no Orcie has that name (undefined). 429: asked too often (rate_limited). Anything else the cloud or the network
  // does wrong (5xx, a reset, a timeout) is cloud_unreachable. Only a real answer may read as "no such name".
  const fetchToken = async (name: string): Promise<string | undefined> => {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) return undefined;
    let r: Response;
    try {
      r = await o.fetch(`${o.base.replace(/\/+$/, "")}/api/v1/names/${name}/statement`, { method: "GET", redirect: "manual", signal: (o.signal ?? (() => AbortSignal.timeout(10_000)))(), headers: { accept: "application/jose" } });
    } catch { throw new PairingError("cloud_unreachable"); }
    if (r.status !== 200) {
      await r.body?.cancel().catch(() => undefined);
      if (r.status === 404) return undefined;
      throw new PairingError("cloud_unreachable"); // 429 included: the daily invite cap is its own code, `daily_cap`, on the invite routes
    }
    try { const t = (await r.text()).trim(); return t.length > 0 && t.length <= MAX ? t : undefined; } catch { throw new PairingError("cloud_unreachable"); }
  };
  return async (name) => {
    const token = await fetchToken(name);
    if (!token) return undefined;
    const check = () => { const k = keys(); return k && k.length ? verifyNameStatement(token, { keys: k, name, nowS: o.nowS(), ...(o.issuer ? { issuer: o.issuer } : {}) }) : undefined; };
    let v = check();
    if (!v || !v.ok) {
      // A new signing key may have been published since the list was stored. If the refresh fails, or still leaves no live key list, the
      // statement cannot be judged at all: that is the cloud's trouble, never "no such name".
      try { await o.refreshKeys(); } catch { throw new PairingError("cloud_unreachable"); }
      if (!keys()?.length) throw new PairingError("cloud_unreachable");
      v = check();
    }
    if (!v || !v.ok) return undefined;
    const pk = Buffer.from(v.value.publicKey, "base64url");
    if (pk.length !== 32) return undefined;
    return { name: v.value.name, publicKey: pk, instanceId: v.value.instanceId };
  };
}

/** 2b: does the cloud still say this paired peer holds the name? The statement's key must equal the key pinned at pairing. The statement's
 * instance id is the cloud's own id, the pinned peer's is derived from its key, so they are never equal and are not compared: the key binds it. */
export async function nameHeldBy(lookup: (name: string) => Promise<NameKey | undefined>, name: string, peerKey: Uint8Array): Promise<boolean> {
  const st = await lookup(name);
  return st !== undefined && Buffer.from(st.publicKey).equals(Buffer.from(peerKey));
}
