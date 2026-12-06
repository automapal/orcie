#!/usr/bin/env node
// The Automapal cloud's root key (cloud-connect.md, C0 "Cloud signing keys"; D70 operations: automapal-commander).
// The root key is pinned in each release and signs only the list of current signing keys (`typ: orcie-keys+jwt`). It lives
// on the owner's Mac, in the config folder, outside the repository and any agent's container, mode 600. This tool never
// prints or exports the private key.
//
//   node tools/cloud-root.mjs init                     make the root key (refuses if one exists); prints the public key
//   node tools/cloud-root.mjs public                   prints the root public key (base64url raw Ed25519, as pinned)
//   node tools/cloud-root.mjs set-wrapping-key <x>     the cloud's wrapping public key, as `init-wrapping-key` printed it
//   node tools/cloud-root.mjs sign-lists [--days N]    the daily run (below)
//   node tools/cloud-root.mjs upload [<cloud url>]     checks the cloud's wrapping key, then sends upload.json
//   node tools/cloud-root.mjs daily [<cloud url>]      sign-lists, then upload (what the LaunchAgent runs)
//   node tools/cloud-root.mjs launchagent <cloud url>  prints the LaunchAgent plist (every 6 h); installs nothing
//   node tools/cloud-root.mjs revoke <kid>             drops one signing key, re-signs at once (current wrapping key)
//   node tools/cloud-root.mjs revoke --breach <x>      after a break-in: a new wrapping key (made on a fresh VM), every
//                                                      signing key replaced, re-signs at once; the old wrapping key refused
//
// The daily run (lead and QA, 2026-12-05; cloud-connect.md C0 "Key upload"): the Mac makes the signing keys. It keeps only
// their public halves {kid, x, exp} (keys.json); it makes new ones so a key is live every day through day +N (default 28),
// one about every 4 days, each live 7, seals each new seed to the cloud's wrapping key (tools/cloud-seal.mjs, checked
// against packages/contract's SEAL_VECTOR) and forgets the seed. It signs one list per day, each with its own future iat
// and only the keys live then, and writes the upload body {wrapping_key_id, keys: [{kid, x, exp, sealed}], lists} to
// upload.json for `PUT /api/v1/keys/lists`. Nothing runs without the configured wrapping key (never pinned on first use).
//
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync, renameSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { newSigningKey, seal, wrappingKeyId } from "./cloud-seal.mjs";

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
const wrapPath = () => join(dir(), "wrapping.json");
const schedulePath = () => join(dir(), "keys.json");
const uploadPath = () => join(dir(), "upload.json");
const SELF = fileURLToPath(import.meta.url);
const LAUNCH_LABEL = "com.automapal.cloud-root";
const DAY = 86400, SPACING = 4 * DAY, LIFE = 7 * DAY;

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

/** An existing key folder must be ours and writable by nobody else (QA). */
function checkDir(d) {
  if (!existsSync(d)) return;
  const st = lstatSync(d);
  if (!st.isDirectory() || st.isSymbolicLink()) die(`${d} is not a plain folder`);
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) die(`${d} is not owned by this user`);
  if (st.mode & 0o022) die(`${d} is writable by group or others; it must be mode 700`);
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
const loadKey = () => { checkDir(dir()); const f = keyPath(); if (!existsSync(f)) die(`no root key at ${f}; run init`); checkFile(f); return createPrivateKey(readFileSync(f)); };

function writeAtomic(f, text) { writeFileSync(`${f}.tmp`, text, { mode: 0o600 }); renameSync(`${f}.tmp`, f); }
function loadWrap() {
  const f = wrapPath();
  if (!existsSync(f)) die(`no wrapping key set (${f}); run set-wrapping-key with the value the cloud printed`);
  checkFile(f);
  const w = JSON.parse(readFileSync(f, "utf8"));
  if (wrappingKeyId(w.x) !== w.id) die(`${f} is damaged (id does not match the key)`);
  return w;
}
function readSchedule() {
  if (!existsSync(schedulePath())) return [];
  checkFile(schedulePath());
  return JSON.parse(readFileSync(schedulePath(), "utf8"));
}

/** Makes keys as needed, seals the new ones, signs the lists and writes upload.json. `drop` removes keys first. */
function run({ drop, why }) {
  const di = process.argv.indexOf("--days");
  const days = di > 0 ? Number(process.argv[di + 1]) : 28;
  if (!Number.isInteger(days) || days < 0 || days > 35) die("--days must be 0 to 35");
  const root = loadKey();
  const wrap = loadWrap();
  const now = Math.floor(Date.now() / 1000);
  // keys.json keeps each key's sealed blob too (ciphertext only the cloud can open), so every upload carries every live key:
  // a day whose upload never reached the cloud is repaired by the next one (QA).
  const keys = readSchedule().filter((k) => k.exp > now && !drop(k) && k.sealed?.wkid === wrap.id);
  let made = 0;
  const add = (exp) => { const k = newSigningKey(); keys.push({ kid: k.kid, x: k.x, exp, sealed: seal({ seed: k.seed, kid: k.kid, exp, wrapPub: wrap.x }) }); k.seed.fill(0); made++; };
  // A new key about every 4 days, each live 7, to the end of the last list, so two overlap during each rotation...
  for (let next = keys.length ? Math.max(...keys.map((k) => k.exp)) + SPACING : now + LIFE; next <= now + days * DAY + LIFE; next += SPACING) add(next);
  // ...then any day still without a key that's live at its iat and expires within 8 days of it (a gap a revocation left)
  // gets one live 7 days from that day.
  const liveAt = (iat) => keys.filter((k) => k.exp > iat && k.exp <= iat + MAX_LIFE_S);
  for (let d = 0; d <= days; d++) { const iat = now + d * DAY; if (liveAt(iat).length === 0) add(iat + LIFE); }
  const last = existsSync(statePath()) ? Number(readFileSync(statePath(), "utf8").trim()) : 0;
  if (!Number.isInteger(last) || last < 0) die(`${statePath()} is damaged`);
  const base = Math.max(now * 100, last + 1);
  const head = b64u({ alg: "EdDSA", typ: "orcie-keys+jwt" });
  const lists = [];
  for (let d = 0; d <= days; d++) {
    const iat = now + d * DAY;
    const live = liveAt(iat).map(({ kid, x, exp }) => ({ kid, x, exp }));
    if (live.length > 10) die(`more than 10 keys are live on day ${d}`);
    const body = b64u({ iss: ISSUER, version: base + d, iat, keys: live });
    lists.push(`${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), root).toString("base64url")}`);
  }
  writeAtomic(uploadPath(), JSON.stringify({ wrapping_key_id: wrap.id, keys: keys.map(({ kid, x, exp, sealed }) => ({ kid, x, exp, sealed })), lists }));
  writeAtomic(schedulePath(), JSON.stringify(keys.map(({ kid, x, exp, sealed }) => ({ kid, x, exp, sealed }))));
  writeAtomic(statePath(), `${base + days}\n`);
  console.log(uploadPath());
  console.error(`signed ${lists.length} lists (versions ${base}..${base + days}), ${made} new key(s) sealed to wrapping key ${wrap.id}${why ? `; ${why}` : ""}`);
  if (why) console.error(`release minimum after this revocation: ${base} (the next release must carry it)`);
}

const [cmd, arg] = process.argv.slice(2);
switch (cmd) {
  case "init": {
    const d = dir(); checkPlace(d); checkDir(d);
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
  case "set-wrapping-key": {
    if (!arg) die("usage: set-wrapping-key <x>");
    let id;
    try { id = wrappingKeyId(arg); } catch { die("the wrapping key must be a raw X25519 public key, 32 bytes, base64url"); }
    if (existsSync(wrapPath())) die(`a wrapping key is already set (${wrapPath()}); after a break-in use revoke --breach`);
    checkPlace(dir()); checkDir(dir()); mkdirSync(dir(), { recursive: true, mode: 0o700 });
    writeFileSync(wrapPath(), JSON.stringify({ id, x: arg, retired: [] }), { mode: 0o600, flag: "wx" });
    console.log(`wrapping key set: id ${id}`);
    break;
  }
  case "sign-lists": {
    run({ drop: () => false });
    break;
  }
  case "upload": {
    // The sending step (QA): checks the cloud's wrapping key against the configured one first, then PUTs upload.json.
    const base = (arg ?? "https://orcie.automapal.com").replace(/\/+$/, "");
    const u = new URL(base);
    if (!(u.protocol === "https:" || (u.protocol === "http:" && u.hostname === "127.0.0.1"))) die("the cloud must be https (http only on 127.0.0.1, for tests)");
    const wrap = loadWrap();
    if (!existsSync(uploadPath())) die(`nothing to upload (${uploadPath()}); run sign-lists first`);
    checkFile(uploadPath());
    const body = readFileSync(uploadPath());
    if (JSON.parse(body.toString("utf8")).wrapping_key_id !== wrap.id) die("upload.json was sealed to another wrapping key; run sign-lists again");
    (async () => {
      let w;
      try { const r = await fetch(`${base}/api/v1/wrapping-key`, { redirect: "error", signal: AbortSignal.timeout(20_000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); w = await r.json(); }
      catch (e) { die(`could not read the cloud's wrapping key: ${e instanceof Error ? e.message : e}`); }
      if (w?.id !== wrap.id || w?.x !== wrap.x) die(`the cloud's wrapping key (${String(w?.id).slice(0, 40)}) is not the configured one (${wrap.id}); nothing sent`);
      let r;
      try { r = await fetch(`${base}/api/v1/keys/lists`, { method: "PUT", headers: { "content-type": "application/json" }, body, redirect: "error", signal: AbortSignal.timeout(60_000) }); }
      catch (e) { die(`the upload failed: ${e instanceof Error ? e.message : e}`); }
      const t = await r.text();
      if (!r.ok) die(`the cloud refused the upload: HTTP ${r.status} ${t.slice(0, 200)}`);
      console.log(`uploaded: ${t.slice(0, 200)}`);
    })();
    break;
  }
  case "daily": {
    // What the LaunchAgent runs: sign today's run, then send it. A failed send leaves upload.json for the next run.
    const url = arg ?? "https://orcie.automapal.com";
    for (const step of [["sign-lists"], ["upload", url]]) {
      const r = spawnSync(process.execPath, [SELF, ...step], { stdio: "inherit", env: process.env });
      if (r.status !== 0) die(`daily: ${step[0]} failed (exit ${r.status})`);
    }
    break;
  }
  case "launchagent": {
    // Prints the LaunchAgent; it installs nothing. Every 6 hours, so a Mac asleep at one slot catches up at the next
    // (each run signs through day +28, so a missed day is harmless).
    if (!arg) die("usage: launchagent <cloud url>");
    const u = new URL(arg);
    if (u.protocol !== "https:") die("the cloud must be https");
    const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const str = (t) => `<string>${esc(t)}</string>`;
    const envVars = process.env.ORCIE_CLOUD_ROOT_DIR ? `  <key>EnvironmentVariables</key><dict><key>ORCIE_CLOUD_ROOT_DIR</key>${str(dir())}</dict>\n` : "";
    process.stdout.write(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(LAUNCH_LABEL)}
  <key>ProgramArguments</key><array>${str(process.execPath)}${str(SELF)}${str("daily")}${str(u.origin)}</array>
  <key>StartCalendarInterval</key><array>${[3, 9, 15, 21].map((h) => `<dict><key>Hour</key><integer>${h}</integer><key>Minute</key><integer>17</integer></dict>`).join("")}</array>
  <key>RunAtLoad</key><true/>
${envVars}  <key>StandardOutPath</key>${str(join(dir(), "daily.log"))}
  <key>StandardErrorPath</key>${str(join(dir(), "daily.log"))}
</dict>
</plist>
`);
    break;
  }
  case "revoke": {
    if (arg === "--breach") {
      const x = process.argv[4];
      if (!x) die("usage: revoke --breach <new wrapping key x>");
      const w = loadWrap();
      let id;
      try { id = wrappingKeyId(x); } catch { die("the new wrapping key must be a raw X25519 public key, 32 bytes, base64url"); }
      if (id === w.id || (w.retired ?? []).includes(id)) die("that wrapping key is the current or a retired one; a breach needs a new wrapping key made on a fresh VM");
      writeAtomic(wrapPath(), JSON.stringify({ id, x, retired: [...(w.retired ?? []), w.id] }));
      run({ drop: () => true, why: "breach: every signing key replaced, the old wrapping key retired" });
    } else {
      if (!arg || !KID.test(arg)) die("usage: revoke <kid> | revoke --breach <x>");
      if (!readSchedule().some((k) => k.kid === arg)) die(`no signing key ${arg} in ${schedulePath()}`);
      run({ drop: (k) => k.kid === arg, why: `revoked ${arg}` });
    }
    break;
  }
  default:
    die("usage: cloud-root.mjs init | public | set-wrapping-key <x> | sign-lists [--days N] | upload [<url>] | daily [<url>] | launchagent <url> | revoke <kid> | revoke --breach <x>");
}
