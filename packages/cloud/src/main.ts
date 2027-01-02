// Entry point. `node dist/main.js` starts the cloud; `node dist/main.js init-wrapping-key <path>` makes the wrapping key and
// prints only its public half and id (the owner puts them in the Mac's cloud-root config). Real Google is required: there is no
// environment switch for a fake.
import { createPrivateKey, randomBytes } from "node:crypto";
import { acmeClient } from "./acme.js";
import { CertOrders } from "./cert-orders.js";
import { cloudflareDns } from "./cloudflare-dns.js";
import { lanDns as makeLanDns, lanSweep, type LanDns } from "./lan-dns.js";
import { LAN_DOMAIN } from "./names.js";
import { readFileSync, writeFileSync } from "node:fs";
import { checkSecretFile, ConfigError, loadConfig } from "./config.js";
import { createGoogleClient } from "./google.js";
import { createIdpChecker } from "./idp.js";
import { createIdpApi } from "./idp-api.js";
import { KeyStore } from "./keystore.js";
import { Names } from "./names.js";
import { Activity } from "./activity.js";
import { Invites } from "./invites.js";
import { Registry } from "./registry.js";
import { newWrappingKey } from "./seal.js";
import { createCloudServer } from "./server.js";
import { ChatGoogle, relayPusher, serviceAccountToken } from "./chat-google.js";
import { watchSite } from "./site.js";

export function initWrappingKey(path: string): { id: string; publicKey: string } {
  const k = newWrappingKey();
  writeFileSync(path, k.privatePem, { flag: "wx", mode: 0o600 }); // never replaces an existing key
  return { id: k.id, publicKey: k.publicRaw };
}

/**
 * The cloud-only secret each instance's `sub` is keyed with: made once in the data directory (mode 600) and kept. Losing it
 * changes every person's `sub` at every instance, so it is never replaced if present.
 */
export function subSecret(dataDir: string): Buffer {
  const path = `${dataDir}/sub-secret`;
  try { writeFileSync(path, randomBytes(32).toString("base64url"), { flag: "wx", mode: 0o600 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  checkSecretFile(path);
  const s = Buffer.from(readFileSync(path, "utf8").trim(), "base64url");
  if (s.length < 32) throw new ConfigError("secret_invalid", path);
  return s;
}

export function start(env: NodeJS.ProcessEnv): { close(): void } {
  const cfg = loadConfig(env);
  const store = new KeyStore({ dbPath: `${cfg.dataDir}/cloud.db`, wrappingPrivatePem: readFileSync(cfg.wrappingKeyPath, "utf8"), root: cfg.root, issuer: cfg.publicOrigin });
  const registry = new Registry({ dbPath: `${cfg.dataDir}/cloud.db` });
  let certs: CertOrders | undefined, lanDns: LanDns | undefined;
  let revokeTimer: NodeJS.Timeout | undefined;
  const log = (l: string) => process.stderr.write(`${l}\n`);
  const sweep = () => { if (lanDns) void lanSweep(names, lanDns, LAN_DOMAIN, log).catch(() => undefined); };
  const names = new Names({ dbPath: `${cfg.dataDir}/cloud.db`, registry, onNameGone: (n) => { void certs?.revokeName(`${n}.${cfg.nameDomain}`); void certs?.revokeName(`${n}.${LAN_DOMAIN}`); setImmediate(sweep); /* D144: its A records, retried by the timer until they go */ }, origin: cfg.publicOrigin, nameDomain: cfg.nameDomain, ...(cfg.relayPublic ? { relayPublic: cfg.relayPublic } : {}) });
  if (cfg.certs) {
    const cf = cloudflareDns({ token: readFileSync(cfg.certs.cloudflareTokenPath, "utf8").trim(), zoneId: cfg.certs.zoneId });
    lanDns = makeLanDns(cf); // D144: the home-network A records use the same zone and credential as DNS-01
    certs = new CertOrders({
      dbPath: `${cfg.dataDir}/cloud.db`,
      dns: cf,
      acme: acmeClient({ directory: cfg.certs.acmeDirectory, accountKey: createPrivateKey(readFileSync(cfg.certs.accountKeyPath, "utf8")), ...(cfg.certs.contact ? { contact: cfg.certs.contact } : {}) }),
    });
    revokeTimer = setInterval(() => { void certs?.retryRevokes(); sweep(); }, 10 * 60_000); revokeTimer.unref();
  }
  // D2038: the shared Google Chat app; a revoked or removed instance loses its spaces.
  const chat = cfg.chat ? new ChatGoogle({ dbPath: `${cfg.dataDir}/cloud.db`, registry, store, names, project: cfg.chat.project, issuer: cfg.publicOrigin, pusher: relayPusher({ url: cfg.chat.pushUrl, key: createPrivateKey(readFileSync(cfg.chat.pushKeyPath, "utf8")) }), token: serviceAccountToken({ keyJson: readFileSync(cfg.chat.saKeyPath, "utf8") }), limits: { ...(cfg.chat.googlePerMinute ? { googlePerMinute: cfg.chat.googlePerMinute } : {}), ...(cfg.chat.googleBurst ? { googleBurst: cfg.chat.googleBurst } : {}) }, log }) : undefined;
  registry.onRevoke = (id) => { if (certs) names.instanceRevoked(id); chat?.instanceGone(id); };
  registry.onRemove = (id) => chat?.instanceGone(id);
  const activity = new Activity({ dbPath: `${cfg.dataDir}/cloud.db` });
  const activityTimer = setInterval(() => { try { activity.nightly(); } catch { /* tried again next hour */ } }, 3_600_000); activityTimer.unref();
  const adminSub = process.env["ORCIE_CLOUD_ADMIN_SUB"]; // D135: the owner's Google `sub`; unset: no /admin
  if (adminSub !== undefined && !/^\d{5,40}$/.test(adminSub)) throw new ConfigError("admin_sub_invalid");
  const invites = new Invites({ dbPath: `${cfg.dataDir}/cloud.db`, registry, names, activity });
  // The Google client secret is read once into memory and only ever sent to Google's token endpoint.
  const googleSecret = readFileSync(cfg.googleClientSecretPath, "utf8").trim();
  if (!googleSecret) throw new ConfigError("google_not_configured");
  const google = createGoogleClient({ clientId: cfg.googleClientId, clientSecret: () => googleSecret });
  const { server } = createCloudServer({ store, registry, names, invites, activity, ...(certs ? { certs } : {}), ...(lanDns ? { lanDns } : {}), google, ...(cfg.idp ? { idp: { check: createIdpChecker({ project: cfg.idp.project }).check, api: createIdpApi({ apiKey: cfg.idp.apiKey }) } } : {}), subSecret: subSecret(cfg.dataDir), ...(adminSub ? { adminSub } : {}), publicOrigin: cfg.publicOrigin, nameDomain: cfg.nameDomain, ...(cfg.siteDir ? { site: watchSite(cfg.siteDir) } : {}), ...(cfg.releasesDir ? { releasesDir: cfg.releasesDir } : {}), ...(chat ? { chat } : {}) });
  server.listen(cfg.port, cfg.host);
  return { close: () => { server.close(); store.close(); registry.close(); names.close(); invites.close(); activity.close(); clearInterval(activityTimer); clearTimeout(revokeTimer); certs?.close(); chat?.close(); } };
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
