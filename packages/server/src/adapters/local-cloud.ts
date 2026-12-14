// D101 gate e2e (owner #98, option o3): two instances against one local cloud. The test runs the real `packages/cloud` and relay
// on loopback; an instance started with ORCIE_TEST_LOCAL_CLOUD uses that cloud, root and relay in place of the pinned ones. Test
// login only: `parseLocalCloud` and `cloudWiring` both refuse it otherwise, so an install can never be pointed at another cloud.
import { createPublicKey, type KeyObject } from "node:crypto";
import { GOOGLE_JWKS_URL } from "./google-keys.js";

export interface LocalCloud {
  /** The cloud's origin, http://127.0.0.1:<port>. */
  readonly base: string;
  /** The cloud's root public key (Ed25519), in place of the pinned CLOUD_ROOT_PUBLIC. */
  readonly root: KeyObject;
  /** The relay's origin, http://127.0.0.1:<port>, or https://127.0.0.1:<port> when `relayCa` is given (D97(a): the relay's TLS front). */
  readonly relay: string;
  /** A throwaway CA (PEM) the test relay's certificate is signed by, trusted for the relay only. */
  readonly relayCa?: string;
  /** Where the test Google serves its key list, http://127.0.0.1:<port>/<path>. */
  readonly googleCerts: string;
}

const LOOPBACK = /^https?:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})(\/[A-Za-z0-9/_.-]*)?$/;

/** ORCIE_TEST_LOCAL_CLOUD: JSON `{ cloud, root, relay, googleCerts }`, every URL on 127.0.0.1. Undefined when unset; throws when
 *  set without test login, or when anything in it is off. */
export function parseLocalCloud(raw: string | undefined, testLogin: boolean): LocalCloud | undefined {
  if (raw === undefined) return undefined;
  if (!testLogin) throw new Error("ORCIE_TEST_LOCAL_CLOUD is a test-only setting and needs ORCIE_TEST_LOGIN=1");
  let v: Record<string, unknown>;
  try { v = JSON.parse(raw) as Record<string, unknown>; } catch { throw new Error("ORCIE_TEST_LOCAL_CLOUD must be JSON"); }
  const url = (k: string, path: boolean): string => {
    const u = v?.[k];
    const m = typeof u === "string" ? LOOPBACK.exec(u) : null;
    if (!m || Number(m[1]) > 65535 || (!path && m[2] && m[2] !== "/")) throw new Error(`ORCIE_TEST_LOCAL_CLOUD.${k} must be http://127.0.0.1:<port>${path ? "/<path>" : ""}`);
    return path ? (u as string) : (u as string).replace(/\/$/, "");
  };
  // D97(a): the relay may run its TLS front. Then its origin is https and the CA that signed its certificate comes with it; an https
  // relay without a CA, or a CA with an http relay, is refused (the CA is for the relay only, and only the test login gets here).
  const ca = v?.["relayCa"];
  const relayUrl = url("relay", false);
  const tls = relayUrl.startsWith("https:");
  if (tls !== (ca !== undefined)) throw new Error("ORCIE_TEST_LOCAL_CLOUD.relay is https only together with relayCa");
  if (ca !== undefined && (typeof ca !== "string" || ca.length > 8192 || !/^-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/.test(ca))) throw new Error("ORCIE_TEST_LOCAL_CLOUD.relayCa must be a PEM certificate");
  for (const k of ["cloud", "googleCerts"]) if (String(v?.[k] ?? "").startsWith("https:")) throw new Error(`ORCIE_TEST_LOCAL_CLOUD.${k} must be http://127.0.0.1:<port>`);
  const x = v?.["root"];
  if (typeof x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(x)) throw new Error("ORCIE_TEST_LOCAL_CLOUD.root must be a base64url Ed25519 public key");
  return { base: url("cloud", false), relay: relayUrl, ...(ca !== undefined ? { relayCa: ca as string } : {}), googleCerts: url("googleCerts", true), root: createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" }) };
}

/** A fetch for the Google key list that reads the test Google's list in place of Google's; nothing else is fetched through it. */
export function localCloudCerts(lc: LocalCloud): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (u !== GOOGLE_JWKS_URL) throw new Error("local cloud: only the Google key list is fetched here");
    return fetch(lc.googleCerts, init);
  }) as typeof fetch;
}
