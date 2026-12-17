// D135: the relay tells the cloud, a few times an hour, which instances have a tunnel open, so the owner can count active installs.
// Ids only (the random instance ids the cloud already knows), at most SEEN_MAX_IDS a request, signed with the relay's own key. A failed
// report is not retried: the next one carries the same ids. Author: automapal-backend-dev-2.
import { createHash, type KeyObject } from "node:crypto";
import { seenMessage, signWith } from "./proof.js";

export const SEEN_MAX_IDS = 1000;
export const SEEN_PATH = "/api/v1/relay/seen";

export function createSeenReporter(o: { cloud: string; key: KeyObject; ids(): string[]; fetch?: typeof fetch; nowMs?: () => number }) {
  const doFetch = o.fetch ?? fetch;
  const now = o.nowMs ?? Date.now;
  const base = o.cloud.replace(/\/+$/, "");
  /** One report for every open tunnel, in requests of at most SEEN_MAX_IDS. Returns how many requests the cloud accepted. */
  return async function report(): Promise<number> {
    const ids = [...new Set(o.ids())];
    let ok = 0;
    for (let i = 0; i < ids.length; i += SEEN_MAX_IDS) {
      const body = JSON.stringify({ ids: ids.slice(i, i + SEEN_MAX_IDS) });
      const iat = Math.floor(now() / 1000);
      try {
        const r = await doFetch(`${base}${SEEN_PATH}`, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(5_000), body,
          headers: { "content-type": "application/json", "orcie-relay-iat": String(iat), "orcie-relay-signature": signWith(o.key, seenMessage(iat, createHash("sha256").update(body).digest("hex"))) } });
        await r.body?.cancel().catch(() => undefined);
        if (r.status === 204) ok++;
      } catch { /* the next report carries them */ }
    }
    return ok;
  };
}
