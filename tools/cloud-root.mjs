#!/usr/bin/env node
// The Automapal cloud's root key (cloud-connect.md, C0 "Cloud signing keys"; D70 operations: automapal-commander).
// The root key is pinned in each release and signs only the list of current signing keys (`typ: orcie-keys+jwt`). It lives
// on the owner's Mac, in the config folder, outside the repository and any agent's container, mode 600. This tool never
// prints or exports the private key.
//
//   node tools/cloud-root.mjs init                      make the key (refuses if one exists); prints the public key
//   node tools/cloud-root.mjs public                    prints the public key (base64url raw Ed25519, as pinned)
//   node tools/cloud-root.mjs sign-list <keys.json>     signs [{kid, x, exp}] as the next version; prints the JWS
//
// ORCIE_CLOUD_ROOT_DIR overrides the folder (tests only). The version only goes up: the last one signed is kept beside
// the key, and each list gets the next number (instances refuse a list whose version is not higher than theirs).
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
  case "sign-list": {
    if (!arg) die("usage: sign-list <keys.json>");
    const key = loadKey();
    let keys;
    try { keys = JSON.parse(readFileSync(arg, "utf8")); } catch { die("keys.json is not readable JSON"); }
    const iat = Math.floor(Date.now() / 1000);
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > 10) die("keys must be a list of 1 to 10 keys");
    const seen = new Set();
    for (const k of keys) {
      if (!k || typeof k !== "object" || Object.keys(k).sort().join() !== "exp,kid,x") die("each key is exactly {kid, x, exp}");
      if (typeof k.kid !== "string" || !KID.test(k.kid) || seen.has(k.kid)) die(`bad or repeated kid: ${String(k.kid)}`);
      seen.add(k.kid);
      if (typeof k.x !== "string" || Buffer.from(k.x, "base64url").length !== 32 || Buffer.from(k.x, "base64url").toString("base64url") !== k.x) die(`key ${k.kid}: x must be a raw Ed25519 public key, base64url`);
      if (!Number.isInteger(k.exp) || k.exp <= iat) die(`key ${k.kid}: exp must be a future unix time`);
      if (k.exp > iat + MAX_LIFE_S) die(`key ${k.kid}: exp is more than 8 days away; instances would refuse the list`);
    }
    const last = existsSync(statePath()) ? Number(readFileSync(statePath(), "utf8").trim()) : 0;
    if (!Number.isInteger(last) || last < 0) die(`${statePath()} is damaged`);
    const version = last + 1;
    const head = b64u({ alg: "EdDSA", typ: "orcie-keys+jwt" });
    const body = b64u({ iss: ISSUER, version, iat, keys });
    const token = `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), key).toString("base64url")}`;
    writeFileSync(`${statePath()}.tmp`, `${version}\n`, { mode: 0o600 });
    renameSync(`${statePath()}.tmp`, statePath());
    console.log(token);
    break;
  }
  default:
    die("usage: cloud-root.mjs init | public | sign-list <keys.json>");
}
