#!/usr/bin/env node
// The Automapal cloud's root key (cloud-connect.md, C0 "Cloud signing keys"; D70 operations: automapal-commander).
// The root key is pinned in each release and signs only the list of current signing keys (`typ: orcie-keys+jwt`). It lives
// on the owner's Mac, in the config folder, outside the repository and any agent's container, mode 600. This tool never
// prints or exports the private key.
//
//   node tools/cloud-root.mjs init                      make the key (refuses if one exists); prints the public key
//   node tools/cloud-root.mjs public                    prints the public key (base64url raw Ed25519, as pinned)
//   node tools/cloud-root.mjs sign-lists <keys.json> [--days N]
//       The daily run (lead, 2026-12-05): signs one list per day for today through day +N (default 28), each with its own
//       iat (now + d days) and only the keys of keys.json ([{kid, x, exp}], the cloud's keys for the next weeks) that
//       are live at that iat and expire within 8 days of it. Prints a JSON array [{iat, version, token}].
//
// ORCIE_CLOUD_ROOT_DIR overrides the folder (tests only). Versions only go up across every run: each is the run's unix time
// x 100 + the day index (and above the highest ever signed, kept beside the key), so each run's lists outrank every list
// signed before, without relying on saved state. That is also how a key is revoked: run
// again without it, and the new lists outrank every pre-signed list that still holds it (QA, 2026-12-05).
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync, renameSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { execFileSync } from "node:child_process";

const ISSUER = "https://orcie.automapal.com";
const MAX_LIFE_S = 8 * 24 * 3600; // instances refuse a key valid more than 8 days after the list was signed
const KID = /^[A-Za-z0-9_-]{1,64}$/;

const die = (m) => { console.error(`cloud-root: ${m}`); process.exit(1); };
const dir = () => {
  if (process.env.ORCIE_CLOUD_ROOT_DIR) return resolve(process.env.ORCIE_CLOUD_ROOT_DIR);
  const base = platform() === "darwin" ? join(homedir(), "Library", "Application Support") : (process.env.XDG_CONFIG_HOME || join(homedir(), ".config"));
  return join(base, "automapal-cloud");
};
const keyPath = () => join(dir(), "root.key");
const statePath = () => join(dir(), "root.version");

/** Never inside a git work tree (a commit must not carry the key) or under /data (an agent's container folder). */
function checkPlace(d) {
  if (d === "/data" || d.startsWith("/data/")) die("refusing a folder under /data (an agent container's storage)");
  let p = d;
  while (!existsSync(p)) p = resolve(p, "..");
  try {
    const top = execFileSync("git", ["-C", p, "rev-parse", "--show-toplevel"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    if (top) { const r = relative(realpathSync(top), realpathSync(p)); if (!r.startsWith("..") && !isAbsolute(r)) die(`refusing a folder inside the git repository ${top}`); }
  } catch { /* not in a repository: fine */ }
}

/** The key file must be a plain file of ours, mode 600. */
function checkFile(f) {
  const st = lstatSync(f);
  if (!st.isFile() || st.isSymbolicLink()) die(`${f} is not a plain file`);
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) die(`${f} is not owned by this user`);
  if ((st.mode & 0o777) !== 0o600) die(`${f} must be mode 600`);
}

const rawX = (pub) => pub.export({ format: "jwk" }).x;
const b64u = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
const loadKey = () => { const f = keyPath(); if (!existsSync(f)) die(`no root key at ${f}; run init`); checkFile(f); return createPrivateKey(readFileSync(f)); };

const [cmd, arg] = process.argv.slice(2);
switch (cmd) {
  case "init": {
    const d = dir(); checkPlace(d);
    if (existsSync(keyPath())) die(`a root key already exists at ${keyPath()}; it is never replaced by this tool (a new root means a new release)`);
    mkdirSync(d, { recursive: true, mode: 0o700 });
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const tmp = `${keyPath()}.tmp`;
    writeFileSync(tmp, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600, flag: "wx" });
    renameSync(tmp, keyPath());
    console.log(`root key made at ${keyPath()} (mode 600)`);
    console.log(`public key (pin this in the release): ${rawX(publicKey)}`);
    break;
  }
  case "public": {
    console.log(rawX(createPublicKey(loadKey())));
    break;
  }
  case "sign-lists": {
    if (!arg) die("usage: sign-lists <keys.json> [--days N]");
    const di = process.argv.indexOf("--days");
    const days = di > 0 ? Number(process.argv[di + 1]) : 28;
    if (!Number.isInteger(days) || days < 0 || days > 35) die("--days must be 0 to 35");
    const key = loadKey();
    let keys;
    try { keys = JSON.parse(readFileSync(arg, "utf8")); } catch { die("keys.json is not readable JSON"); }
    const now = Math.floor(Date.now() / 1000);
    if (!Array.isArray(keys) || keys.length === 0) die("keys must be a non-empty list");
    const seen = new Set();
    for (const k of keys) {
      if (!k || typeof k !== "object" || Object.keys(k).sort().join() !== "exp,kid,x") die("each key is exactly {kid, x, exp}");
      if (typeof k.kid !== "string" || !KID.test(k.kid) || seen.has(k.kid)) die(`bad or repeated kid: ${String(k.kid)}`);
      seen.add(k.kid);
      if (typeof k.x !== "string" || Buffer.from(k.x, "base64url").length !== 32 || Buffer.from(k.x, "base64url").toString("base64url") !== k.x) die(`key ${k.kid}: x must be a raw Ed25519 public key, base64url`);
      if (!Number.isInteger(k.exp)) die(`key ${k.kid}: exp must be a unix time`);
    }
    const last = existsSync(statePath()) ? Number(readFileSync(statePath(), "utf8").trim()) : 0;
    if (!Number.isInteger(last) || last < 0) die(`${statePath()} is damaged`);
    // Versions come from the signing time (lead): run time x 100 + day index, so they keep going up even if the Mac is
    // restored or replaced and the state file is lost. The state file is only an extra check (a clock set back).
    const base = Math.max(now * 100, last + 1);
    const head = b64u({ alg: "EdDSA", typ: "orcie-keys+jwt" });
    const out = [];
    for (let d = 0; d <= days; d++) {
      const iat = now + d * 86400;
      const live = keys.filter((k) => k.exp > iat && k.exp <= iat + MAX_LIFE_S);
      if (live.length === 0) die(`no key is live on day ${d} (iat ${iat}); the cloud must make keys 4 weeks ahead`);
      if (live.length > 10) die(`more than 10 keys are live on day ${d}`);
      const version = base + d;
      const body = b64u({ iss: ISSUER, version, iat, keys: live });
      out.push({ iat, version, token: `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), key).toString("base64url")}` });
    }
    writeFileSync(`${statePath()}.tmp`, `${base + days}\n`, { mode: 0o600 });
    renameSync(`${statePath()}.tmp`, statePath());
    console.log(JSON.stringify(out));
    // After a revocation, the next release must carry this as its minimum list version (QA, lead).
    console.error(`release minimum after a revocation: ${base} (the version of today's list)`);
    break;
  }
  default:
    die("usage: cloud-root.mjs init | public | sign-lists <keys.json> [--days N]");
}
