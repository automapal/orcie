// C0 (D40): the instance's side of sign-in through the Automapal cloud. The cloud's endpoints (contract @orcie/contract cloud.ts):
//   GET  {cloud}/api/v1/keys                    -> the root-signed signing-key list (a compact JWS, text)
//   GET  {cloud}/signin?...                     the browser goes here; the cloud runs Google and sends it back with a code
//   POST {cloud}/api/v1/signin/exchange         {instance_id, code, iat}, signed with the instance key -> {assertion}
// The assertion never passes through the browser: the instance fetches it with the one-time code, server to server.
// Only the pinned cloud address is ever called, with no redirects followed.
import { sign, type KeyObject } from "node:crypto";
import { acceptsKeyList, liveKeys, verifyAssertion, verifyKeyList, type CloudClaims, type Checked, type KeyList, type Purpose } from "../domain/cloud-signin.js";
import type { CloudStore } from "./sqlite-cloud.js";

export const CLOUD_URL = "https://orcie.automapal.com";
const REFRESH_MS = 5 * 60_000;
const MAX_BYTES = 64 * 1024;

export interface CloudSignIn {
  /** This instance's id at the cloud, if registered. */
  instanceId(): string | undefined;
  /** Google is offered only while registered and holding a root-verified list with a live key. Never calls the cloud. */
  available(): boolean;
  /** Where to send the browser to sign in or link. */
  authorizeUrl(p: { purpose: Purpose; state: string; nonce: string; redirectUri: string }): string;
  /** Trades the one-time code for the assertion and checks it. `cloud_unreachable` if the cloud can't be reached. */
  exchange(p: { code: string; purpose: Purpose; nonce: string }): Promise<Checked<CloudClaims>>;
  /** Fetches the key list: at most once in 5 minutes (the background job and an unknown kid share that window). */
  refreshKeys(): Promise<void>;
}

async function capped(r: Response): Promise<string | undefined> {
  if (Number(r.headers.get("content-length") ?? "0") > MAX_BYTES || !r.body) { await r.body?.cancel().catch(() => undefined); return r.body ? undefined : ""; }
  const reader = r.body.getReader(); const parts: Uint8Array[] = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > MAX_BYTES) { await reader.cancel().catch(() => undefined); return undefined; }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

export function createCloudSignIn(o: {
  store: CloudStore;
  /** The cloud's root key, pinned in the release (never fetched). */
  root: KeyObject;
  /** The instance's own Ed25519 private key (the C2 peer identity key). */
  instanceKey: KeyObject;
  nowS(): number;
  nowMs(): number;
  fetch?: typeof fetch;
  /** Only for tests: a fake cloud. */
  base?: string;
  onKeyListRefused?(reason: string): void;
}): CloudSignIn {
  const base = (o.base ?? CLOUD_URL).replace(/\/+$/, "");
  const doFetch = o.fetch ?? fetch;
  let parsed: { token: string; list: KeyList } | undefined;
  let lastTry = -Infinity;
  let pending: Promise<void> | undefined;
  const held = (): KeyList | undefined => {
    const h = o.store.keyList();
    if (!h) return undefined;
    if (parsed?.token === h.token) return parsed.list;
    // Re-checked on load: a list written to the database by anything but this code is still only taken with the root's signature.
    const r = verifyKeyList(h.token, o.root, o.nowS());
    if (!r.ok || r.value.version !== h.version) return undefined;
    parsed = { token: h.token, list: r.value };
    return r.value;
  };
  const refresh = async () => {
    lastTry = o.nowMs();
    let token: string | undefined;
    try {
      const r = await doFetch(`${base}/api/v1/keys`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { accept: "application/jose" } });
      if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); return; }
      token = (await capped(r))?.trim();
    } catch { return; }
    if (!token) return;
    const v = verifyKeyList(token, o.root, o.nowS());
    if (!v.ok) { o.onKeyListRefused?.(v.reason); return; }
    const h = o.store.keyList();
    const highest = Math.max(o.store.highestVersion(), h?.version ?? 0);
    if (!acceptsKeyList(h ? { version: highest, token: h.token } : highest > 0 ? { version: highest, token: "" } : undefined, { version: v.value.version, token })) { o.onKeyListRefused?.("rollback"); return; }
    if (h?.token === token) return;
    o.store.setKeyList({ version: v.value.version, token });
    parsed = { token, list: v.value };
  };
  const api: CloudSignIn = {
    instanceId: () => o.store.registration()?.instanceId,
    available: () => api.instanceId() !== undefined && liveKeys(held(), o.nowS()).length > 0,
    authorizeUrl(p) {
      const q = new URLSearchParams({ instance: api.instanceId() ?? "", purpose: p.purpose, state: p.state, nonce: p.nonce, redirect_uri: p.redirectUri });
      return `${base}/signin?${q}`;
    },
    async refreshKeys() {
      if (pending) return pending;
      if (o.nowMs() - lastTry < REFRESH_MS) return;
      pending = refresh().finally(() => { pending = undefined; });
      return pending;
    },
    async exchange(p) {
      const instanceId = api.instanceId();
      if (!instanceId) return { ok: false, reason: "not_registered" };
      const body = JSON.stringify({ instance_id: instanceId, code: p.code, iat: o.nowS() });
      let assertion: unknown;
      try {
        const r = await doFetch(`${base}/api/v1/signin/exchange`, {
          method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000),
          headers: { "content-type": "application/json", "orcie-instance-signature": sign(null, Buffer.from(body), o.instanceKey).toString("base64url") },
          body,
        });
        if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); return { ok: false, reason: r.status >= 500 ? "cloud_unreachable" : "exchange_refused" }; }
        const text = await capped(r);
        assertion = text === undefined ? undefined : (JSON.parse(text) as { assertion?: unknown }).assertion;
      } catch (e) {
        return { ok: false, reason: e instanceof SyntaxError ? "exchange_refused" : "cloud_unreachable" };
      }
      if (typeof assertion !== "string") return { ok: false, reason: "exchange_refused" };
      const check = (keys: KeyList | undefined) => verifyAssertion(assertion as string, { keys: liveKeys(keys, o.nowS()), instanceId, purpose: p.purpose, nonce: p.nonce, nowS: o.nowS(), useJti: (j, exp) => o.store.useJti(j, exp, o.nowS()) });
      let r = check(held());
      // An unknown kid: one refetch of the list (at most once in the refresh window), then once more.
      if (!r.ok && r.reason === "unknown_kid") { await api.refreshKeys(); r = check(held()); }
      return r;
    },
  };
  return api;
}
