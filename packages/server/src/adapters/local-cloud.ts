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
  /** The relay's origin, http://127.0.0.1:<port>. */
  readonly relay: string;
  /** Where the test Google serves its key list, http://127.0.0.1:<port>/<path>. */
  readonly googleCerts: string;
}

const LOOPBACK = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})(\/[A-Za-z0-9/_.-]*)?$/;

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
  const x = v?.["root"];
  if (typeof x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(x)) throw new Error("ORCIE_TEST_LOCAL_CLOUD.root must be a base64url Ed25519 public key");
  return { base: url("cloud", false), relay: url("relay", false), googleCerts: url("googleCerts", true), root: createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" }) };
}

/** A fetch for the Google key list that reads the test Google's list in place of Google's; nothing else is fetched through it. */
export function localCloudCerts(lc: LocalCloud): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (u !== GOOGLE_JWKS_URL) throw new Error("local cloud: only the Google key list is fetched here");
    return fetch(lc.googleCerts, init);
  }) as typeof fetch;
}
