// The relay's entry point. Configuration only from the environment; secret files must be mode 600 and outside any git
// repository (the same rules as packages/cloud).
//
//   ORCIE_RELAY_TUNNEL_HOST   the tunnel endpoint's host (e.g. relay.orcie.automapal.com)
//   ORCIE_RELAY_CLOUD         the cloud's base URL: https://orcie.automapal.com, or on the VM http://127.0.0.1:<port>
//   ORCIE_RELAY_API_HOST      D74: the cloud's own host (orcie.automapal.com), served by the cloud on ORCIE_RELAY_CLOUD's
//                             loopback port; needs ORCIE_RELAY_CLOUD to be http://127.0.0.1:<port>. The certificate must
//                             then cover this host as well as *.orcie.automapal.com.
//   ORCIE_RELAY_KEY           the relay's own Ed25519 private key (PEM); its public half is pinned in the cloud's config
//   ORCIE_RELAY_CERT, ORCIE_RELAY_CERT_KEY   the *.orcie.automapal.com certificate chain and key (reloaded on change)
//   ORCIE_RELAY_STATE_DIR     where the traffic count is kept (mode 700)
//   ORCIE_RELAY_TERMINATE     D97(a): "0" refuses tunnels without `passthrough` and names whose tunnel has none (default: mixed mode, where
//                             they are still ended here with the certificate above). The relay always routes by the ClientHello's SNI.
//   ORCIE_RELAY_PORT          default 443;  ORCIE_RELAY_HOST  default 0.0.0.0
//   ORCIE_RELAY_CAP_MB        default 900; a name's share is a third of it unless ORCIE_RELAY_NAME_SHARE_MB is set
//   ORCIE_RELAY_CLOUD_PUSH_KEY  #2038 §5: the cloud's push public key (raw Ed25519, base64url), pinned here; with
//                             ORCIE_RELAY_PUSH_PORT it opens the push listener on 127.0.0.1 only (the cloud's ORCIE_CLOUD_CHAT_PUSH_URL).
//                             Set both or neither.
//
//   node dist/main.js keygen <path>   writes a new relay key (mode 600) and prints its public half for the cloud's config.
import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DEFAULT_CAP, MB, TrafficCap } from "./cap.js";
import { createLookups } from "./lookup.js";
import { createSeenReporter } from "./seen.js";
import { rawKey, rawOf } from "./proof.js";
import { createPushListener } from "./push.js";
import { createRelay, type Relay } from "./relay.js";

const fail = (m: string): never => { console.error(`orcie-relay: ${m}`); process.exit(78); };
const inRepo = (p: string, dir = false) => { let d = dir ? resolve(p) : dirname(resolve(p)); for (;;) { if (existsSync(join(d, ".git"))) return true; const u = dirname(d); if (u === d) return false; d = u; } };
const secret = (p: string) => {
  let st; try { st = statSync(p); } catch { return fail(`missing: ${p}`); }
  if (!st.isFile() || (st.mode & 0o077) !== 0) fail(`${p} must be a file with mode 600`);
  if (inRepo(p)) fail(`${p} is inside a git repository`);
};
const need = (k: string): string => process.env[k] || fail(`set ${k}`);
const mb = (k: string, d: number) => { const v = process.env[k]; if (!v) return d; const n = Number(v); if (!Number.isFinite(n) || n <= 0) fail(`${k} must be a positive number`); return Math.floor(n * MB); };

if (process.argv[2] === "keygen") {
  const out = process.argv[3] ?? fail("keygen <path>");
  if (existsSync(out)) fail(`${out} exists; not overwritten`);
  if (inRepo(out)) fail(`${out} is inside a git repository`);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  writeFileSync(out, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600, flag: "wx" });
  console.log(`relay public key (pin it in the cloud's config): ${rawOf(publicKey)}`);
  process.exit(0);
}

const keyPath = resolve(need("ORCIE_RELAY_KEY")); secret(keyPath);
let key: KeyObject;
try { key = createPrivateKey(readFileSync(keyPath)); if (key.asymmetricKeyType !== "ed25519") throw new Error(); } catch { fail("ORCIE_RELAY_KEY is not an Ed25519 private key"); }
const certFile = resolve(need("ORCIE_RELAY_CERT")), certKey = resolve(need("ORCIE_RELAY_CERT_KEY"));
secret(certKey);
const stateDir = resolve(need("ORCIE_RELAY_STATE_DIR"));
try { const st = statSync(stateDir); if (!st.isDirectory() || (st.mode & 0o077) !== 0) fail(`${stateDir} must be a folder with mode 700`); } catch { fail(`missing: ${stateDir}`); }
const cloud = need("ORCIE_RELAY_CLOUD");
const loopback = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/?$/.exec(cloud);
if (!loopback && !/^https:\/\/[^/]+\/?$/.test(cloud)) fail("ORCIE_RELAY_CLOUD must be an https origin or http://127.0.0.1:<port>");
const apiHost = process.env["ORCIE_RELAY_API_HOST"];
if (apiHost !== undefined && !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(apiHost)) fail("ORCIE_RELAY_API_HOST must be a lower-case host name");
if (apiHost && !loopback) fail("ORCIE_RELAY_API_HOST needs ORCIE_RELAY_CLOUD=http://127.0.0.1:<port>");
const api = apiHost && loopback ? { host: apiHost, port: Number(loopback[1]) } : undefined;
const globalBytes = mb("ORCIE_RELAY_CAP_MB", DEFAULT_CAP.globalBytes);
const pushKeyText = process.env["ORCIE_RELAY_CLOUD_PUSH_KEY"], pushPortText = process.env["ORCIE_RELAY_PUSH_PORT"];
if ((pushKeyText === undefined) !== (pushPortText === undefined)) fail("set both ORCIE_RELAY_CLOUD_PUSH_KEY and ORCIE_RELAY_PUSH_PORT, or neither");
const pushKey = pushKeyText === undefined ? undefined : rawKey(pushKeyText) ?? fail("ORCIE_RELAY_CLOUD_PUSH_KEY is not a raw Ed25519 public key (base64url)");
const pushPort = pushPortText === undefined ? undefined : Number(pushPortText);
if (pushPort !== undefined && (!Number.isInteger(pushPort) || pushPort < 1 || pushPort > 65535)) fail("ORCIE_RELAY_PUSH_PORT must be a port number");
const cfg = { ...DEFAULT_CAP, globalBytes, perNameBytes: mb("ORCIE_RELAY_NAME_SHARE_MB", Math.floor(globalBytes / 3)) };

let relay: Relay | undefined;
const cap = new TrafficCap({ file: join(stateDir, "traffic.json"), cfg, warn: (scope, pct) => {
  console.log(JSON.stringify({ t: new Date().toISOString(), ev: "traffic_warning", scope, pct }));
  relay?.notice(scope, pct);
} });
cap.sampleIface();
const nameDomain = process.env["ORCIE_NAME_DOMAIN"]; if (nameDomain !== undefined && !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(nameDomain)) fail("ORCIE_NAME_DOMAIN must be a lower-case DNS domain");
relay = createRelay({ tunnelHost: need("ORCIE_RELAY_TUNNEL_HOST"), ...(nameDomain ? { domain: nameDomain } : {}), lookups: createLookups({ cloud, key: key! }), cap, tls: { certFile, keyFile: certKey }, sni: { terminate: process.env["ORCIE_RELAY_TERMINATE"] !== "0" }, ...(api ? { api } : {}) });
// The interface is sampled and the count written every 30 s, and on the way out, so a restart or reboot loses at most that.
const tick = setInterval(() => { try { cap.sampleIface(); cap.save(); } catch (e) { console.error(`orcie-relay: traffic count not saved: ${(e as Error).message}`); } }, 30_000);
// D135: tell the cloud which instances have a tunnel open (ids only), soon after start and every 10 minutes.
const reportSeen = createSeenReporter({ cloud, key: key!, ids: () => relay?.instances() ?? [] });
const seenTick = setInterval(() => { void reportSeen(); }, 600_000); seenTick.unref();
setTimeout(() => { void reportSeen(); }, 60_000).unref();
const pushListener = pushKey ? createPushListener({ key: pushKey, push: relay.push }) : undefined;
const stop = () => { clearInterval(tick); clearInterval(seenTick); try { cap.sampleIface(); cap.save(); } catch { /* best effort */ } pushListener?.close(); relay?.close(); setTimeout(() => process.exit(0), 1500).unref(); };
process.on("SIGTERM", stop); process.on("SIGINT", stop);
const port = Number(process.env["ORCIE_RELAY_PORT"] ?? 443);
relay.server.listen(port, process.env["ORCIE_RELAY_HOST"] ?? "0.0.0.0", () => {
  console.log(JSON.stringify({ t: new Date().toISOString(), ev: "relay_listening", port, relayKey: rawOf(createPublicKey(key)) }));
});
// Loopback only, never a configurable host: the cloud runs on the same VM, and nothing else may post pushes.
pushListener?.listen(pushPort, "127.0.0.1", () => console.log(JSON.stringify({ t: new Date().toISOString(), ev: "push_listening", port: pushPort })));
