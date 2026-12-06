// Entry point. `node dist/main.js` starts the cloud; `node dist/main.js init-wrapping-key <path>` makes the wrapping key and
// prints only its public half and id (the owner puts them in the Mac's cloud-root config). Real Google is required: there is no
// environment switch for a fake.
import { readFileSync, writeFileSync } from "node:fs";
import { ConfigError, loadConfig } from "./config.js";
import { KeyStore } from "./keystore.js";
import { NameStore } from "./names.js";
import { Registry } from "./registry.js";
import { newWrappingKey } from "./seal.js";
import { createCloudServer } from "./server.js";

export function initWrappingKey(path: string): { id: string; publicKey: string } {
  const k = newWrappingKey();
  writeFileSync(path, k.privatePem, { flag: "wx", mode: 0o600 }); // never replaces an existing key
  return { id: k.id, publicKey: k.publicRaw };
}

export function start(env: NodeJS.ProcessEnv): { close(): void } {
  const cfg = loadConfig(env);
  const store = new KeyStore({ dbPath: `${cfg.dataDir}/cloud.db`, wrappingPrivatePem: readFileSync(cfg.wrappingKeyPath, "utf8"), root: cfg.root });
  const registry = new Registry({ dbPath: `${cfg.dataDir}/cloud.db` });
  // C1 names take each instance's key and owner from the C0 registry (a revoked instance has none).
  const names = new NameStore({ dbPath: `${cfg.dataDir}/names.db`, instances: (id) => registry.instance(id) });
  const { server } = createCloudServer({ store, registry, names, ...(cfg.relayPublic ? { relayKey: cfg.relayPublic } : {}) });
  server.listen(cfg.port, cfg.host);
  return { close: () => { server.close(); store.close(); registry.close(); names.close(); } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    if (process.argv[2] === "init-wrapping-key" && process.argv[3]) {
      const r = initWrappingKey(process.argv[3]);
      console.log(`wrapping key id: ${r.id}\nwrapping public key: ${r.publicKey}`);
    } else start(process.env);
  } catch (e) {
    console.error(e instanceof ConfigError ? `orcie-cloud: ${e.message}` : "orcie-cloud: failed to start");
    process.exit(1);
  }
}
