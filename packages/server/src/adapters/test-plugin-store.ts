// #1538 e2e [automapal-orcie-be]: two test-only hooks so an e2e run can drive the plugin store end to end (lead #6963).
// ORCIE_TEST_PLUGIN_STORE_LOOPBACK=1 lets the store's index and package URLs be `https://localhost:<port>` (a mirror the test runs,
// its certificate trusted through NODE_EXTRA_CA_CERTS); every other host keeps the 443 pin and the full address check.
// ORCIE_TEST_PLUGIN_ORCIE_KEY=<kid>:<raw base64url Ed25519 public key> is the Orcie counter-sign key a "verified" badge is checked
// against. Both are read once at start-up and only with test login: start-up stops when either is set without it, and
// startServer refuses them too.
import { ed25519PublicKey, type OrciePluginKey } from "@orcie/plugin-sdk";

export interface TestPluginStore {
  /** Store URLs may be https://localhost:<port>. */
  readonly loopback: boolean;
  /** The Orcie counter-sign key, when set. */
  readonly orcieKey?: OrciePluginKey;
}

const KID = /^[A-Za-z0-9._-]{1,64}$/;

/** Undefined when neither is set; throws when one is set without test login, or is off. */
export function parseTestPluginStore(env: NodeJS.ProcessEnv, testLogin: boolean): TestPluginStore | undefined {
  const lb = env["ORCIE_TEST_PLUGIN_STORE_LOOPBACK"], ok = env["ORCIE_TEST_PLUGIN_ORCIE_KEY"];
  if (lb === undefined && ok === undefined) return undefined;
  for (const [k, v] of [["ORCIE_TEST_PLUGIN_STORE_LOOPBACK", lb], ["ORCIE_TEST_PLUGIN_ORCIE_KEY", ok]] as const) {
    if (v !== undefined && !testLogin) throw new Error(`${k} is a test-only setting and needs ORCIE_TEST_LOGIN=1`);
  }
  if (lb !== undefined && lb !== "1") throw new Error("ORCIE_TEST_PLUGIN_STORE_LOOPBACK must be 1");
  let orcieKey: OrciePluginKey | undefined;
  if (ok !== undefined) {
    const i = ok.indexOf(":");
    const kid = ok.slice(0, i), raw = ok.slice(i + 1);
    const key = i > 0 && KID.test(kid) ? ed25519PublicKey(raw) : undefined;
    if (!key) throw new Error("ORCIE_TEST_PLUGIN_ORCIE_KEY must be <kid>:<raw base64url Ed25519 public key>");
    orcieKey = { kid, key };
  }
  return { loopback: lb === "1", ...(orcieKey ? { orcieKey } : {}) };
}
