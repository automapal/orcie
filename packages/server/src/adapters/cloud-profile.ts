// D92 step 2: the cloud this install talks to, overridable for self-hosting. Unset, the install uses the values pinned in this release
// (CLOUD_URL, CLOUD_ROOT_PUBLIC, RELAY_URL, GOOGLE_CLIENT_ID). Set, the operator names their own cloud and its root key together:
//   ORCIE_CLOUD_URL            the cloud's origin (https; http only on the loopback, for a cloud on this machine)
//   ORCIE_CLOUD_ROOT_PUBLIC    that cloud's root public key (Ed25519, base64url, 43 characters); required with ORCIE_CLOUD_URL
//   ORCIE_NAME_DOMAIN          the domain instance names live under (names are `<name>.<domain>`; today's cloud: user.orcie.automapal.com); required with the two above
//   ORCIE_RELAY_URL            the relay's tunnel endpoint (https; none: this install opens no tunnel)
//   ORCIE_IDP_PROJECT          the cloud's Identity Platform project id (email accounts: their ID tokens are checked against it); none: email owners are refused
//   ORCIE_GOOGLE_CLIENT_ID     the Google OAuth client the cloud uses (its ID tokens are checked against it); default: the pinned one
// A URL without a key, or a key without a URL, is refused, so a half-changed setup can never trust the pinned root for another cloud's
// answers (or the other way round). Security never relies on this being hidden: it is an operator's explicit choice, shown in the audit log
// at start-up and in `orcie status`. Author: automapal-backend-dev-2.
import { createPublicKey, type KeyObject } from "node:crypto";

export interface CloudProfile {
  readonly cloud: string;
  readonly root: KeyObject;
  readonly nameDomain: string;
  readonly relay?: string;
  readonly googleClientId?: string;
  readonly idpProject?: string;
}
const HTTPS_ORIGIN = /^https:\/\/[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:[1-9][0-9]{0,4})?$/;
const LOOPBACK_HTTP = /^http:\/\/(127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/;
const DOMAIN = /^(?=.{3,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const IDP_PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const GOOGLE_ID = /^[0-9]{6,20}-[a-z0-9]{8,64}\.apps\.googleusercontent\.com$/;

export function parseCloudProfile(env: NodeJS.ProcessEnv): CloudProfile | undefined {
  const url = env["ORCIE_CLOUD_URL"], rootX = env["ORCIE_CLOUD_ROOT_PUBLIC"], relay = env["ORCIE_RELAY_URL"], gid = env["ORCIE_GOOGLE_CLIENT_ID"], domain = env["ORCIE_NAME_DOMAIN"], idp = env["ORCIE_IDP_PROJECT"];
  if (url === undefined && rootX === undefined && relay === undefined && gid === undefined && domain === undefined && idp === undefined) return undefined;
  if (url === undefined || rootX === undefined || domain === undefined) throw new Error("ORCIE_CLOUD_URL, ORCIE_CLOUD_ROOT_PUBLIC and ORCIE_NAME_DOMAIN must be set together (and ORCIE_RELAY_URL / ORCIE_GOOGLE_CLIENT_ID only with them)");
  const origin = (v: string, name: string, httpLoopback: boolean): string => {
    const u = v.replace(/\/+$/, "");
    if (!HTTPS_ORIGIN.test(u) && !(httpLoopback && LOOPBACK_HTTP.test(u))) throw new Error(`${name} must be an https origin such as https://cloud.example.org${httpLoopback ? " (http only on 127.0.0.1 or localhost)" : ""}`);
    const port = /:(\d+)$/.exec(u)?.[1]; if (port !== undefined && Number(port) > 65535) throw new Error(`${name}: bad port`);
    return u;
  };
  if (!/^[A-Za-z0-9_-]{43}$/.test(rootX)) throw new Error("ORCIE_CLOUD_ROOT_PUBLIC must be a base64url Ed25519 public key (43 characters)");
  if (!DOMAIN.test(domain)) throw new Error("ORCIE_NAME_DOMAIN must be a lower-case DNS domain such as user.example.org");
  if (gid !== undefined && !GOOGLE_ID.test(gid)) throw new Error("ORCIE_GOOGLE_CLIENT_ID is not a Google OAuth client id");
  if (idp !== undefined && !IDP_PROJECT_ID.test(idp)) throw new Error("ORCIE_IDP_PROJECT is not an Identity Platform project id");
  let root: KeyObject;
  try { root = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: rootX }, format: "jwk" }); } catch { throw new Error("ORCIE_CLOUD_ROOT_PUBLIC is not an Ed25519 public key"); }
  return { cloud: origin(url, "ORCIE_CLOUD_URL", true), root, nameDomain: domain, ...(relay !== undefined ? { relay: origin(relay, "ORCIE_RELAY_URL", false) } : {}), ...(gid !== undefined ? { googleClientId: gid } : {}), ...(idp !== undefined ? { idpProject: idp } : {}) };
}
