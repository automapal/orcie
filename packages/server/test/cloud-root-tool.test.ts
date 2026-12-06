// tools/cloud-root.mjs (D70, operations): the Mac makes the signing keys, seals them to the cloud's wrapping key and signs a
// list per day. Checked end to end against the real cloud: the upload body goes into packages/cloud's KeyStore.importRun,
// and every list passes the instance's own verifyKeyList. Seeds never reach stdout, stderr or the Mac's files.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { verifyKeyList } from "../src/domain/cloud-signin.js";
import { KeyStore } from "../../cloud/src/keystore.js";
import { newWrappingKey } from "../../cloud/src/seal.js";
import { createCloudServer } from "../../cloud/src/server.js";
import type { AddressInfo } from "node:net";
import { SEAL_VECTOR } from "../../contract/src/seal-vector.js";
// @ts-expect-error: a plain .mjs tool, no types
import { seal } from "../../../tools/cloud-seal.mjs";

const TOOL = resolve(__dirname, "../../../tools/cloud-root.mjs");
const DAY = 86400;
let dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });
const fresh = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "orcie-root-"))); dirs.push(d); return d; };
const tool = (d: string, ...args: string[]) => spawnSync(process.execPath, [TOOL, ...args], { env: { ...process.env, ORCIE_CLOUD_ROOT_DIR: join(d, "mac") }, encoding: "utf8" });
const now = () => Math.floor(Date.now() / 1000);

/** A Mac with its root key and the cloud's wrapping key set, and a cloud KeyStore pinned to that root. */
function setup() {
  const d = fresh();
  const i = tool(d, "init");
  expect(i.status).toBe(0);
  const rootX = /public key \(pin this in the release\): (\S+)/.exec(i.stdout)![1]!;
  const root = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: rootX }, format: "jwk" });
  const wrap = newWrappingKey();
  expect(tool(d, "set-wrapping-key", wrap.publicRaw).status).toBe(0);
  mkdirSync(join(d, "cloud"));
  const store = new KeyStore({ dbPath: join(d, "cloud", "keys.db"), wrappingPrivatePem: wrap.privatePem, root });
  return { d, root, wrap, store };
}
const upload = (d: string) => JSON.parse(readFileSync(join(d, "mac", "upload.json"), "utf8")) as { wrapping_key_id: string; keys: { kid: string; x: string; exp: number; sealed: unknown }[]; lists: string[] };
const payload = (t: string) => JSON.parse(Buffer.from(t.split(".")[1]!, "base64url").toString()) as { version: number; iat: number; keys: { kid: string; exp: number }[] };

describe("tools/cloud-root.mjs", () => {
  it("seals exactly as the shared vector says (byte for byte with the cloud's seal.ts)", () => {
    const wrapPub = createPublicKey(createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), Buffer.from(SEAL_VECTOR.wrappingPrivateSeed, "base64url")]), format: "der", type: "pkcs8" })).export({ format: "jwk" }).x;
    const out = seal({ seed: Buffer.from(SEAL_VECTOR.seed, "base64url"), kid: SEAL_VECTOR.kid, exp: SEAL_VECTOR.exp, wrapPub, fixed: { ephPriv: SEAL_VECTOR.ephemeralPrivateSeed, nonce: SEAL_VECTOR.nonce } });
    expect(out).toEqual(SEAL_VECTOR.sealed);
  });

  it("the daily run: the cloud imports it, serves today's list, and every list passes the instance's check at its iat", () => {
    const { d, root, store } = setup();
    const r = tool(d, "sign-lists");
    expect(r.status).toBe(0);
    const body = upload(d);
    expect(body.lists).toHaveLength(29);
    expect(store.importRun(body)).toEqual({ ok: true, lists: 29, keys: body.keys.length });
    expect(verifyKeyList(store.currentList(now())!.token, root, now()).ok).toBe(true);
    for (const t of body.lists) {
      const p = payload(t);
      expect(verifyKeyList(t, root, p.iat).ok).toBe(true);
      expect(p.keys.length).toBeGreaterThanOrEqual(1);
    }
    // Most days hold two keys, so a rotation never leaves an instance without one.
    expect(body.lists.filter((t) => payload(t).keys.length >= 2).length).toBeGreaterThan(20);
    // No seed anywhere on the Mac: its files hold only public halves and sealed keys.
    for (const f of readdirSync(join(d, "mac"))) expect(readFileSync(join(d, "mac", f), "utf8")).not.toMatch(/"(d|seed)"\s*:/);
    // The next day's run adds no key it doesn't need, and the cloud accepts it (versions only go up).
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
    expect(tool(d, "sign-lists").status).toBe(0);
    expect(store.importRun(upload(d)).ok).toBe(true);
  });

  it("a day whose upload never reached the cloud is repaired by the next run (QA)", () => {
    const { d, store } = setup();
    tool(d, "sign-lists"); // never sent
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
    tool(d, "sign-lists");
    expect(store.importRun(upload(d)).ok).toBe(true);
  });

  it("upload: checks the cloud's wrapping key first, then sends; a cloud with another wrapping key gets nothing", async () => {
    const { d, store, root } = setup();
    tool(d, "sign-lists");
    const serve = async (st: KeyStore) => { const { server } = createCloudServer({ store: st }); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }; };
    const runAsync = (...args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>((res) => {
      const p = require("node:child_process").spawn(process.execPath, [TOOL, ...args], { env: { ...process.env, ORCIE_CLOUD_ROOT_DIR: join(d, "mac") } });
      let stdout = "", stderr = "";
      p.stdout.on("data", (b: Buffer) => (stdout += b)); p.stderr.on("data", (b: Buffer) => (stderr += b));
      p.on("close", (status: number | null) => res({ status, stdout, stderr }));
    });
    // A PUT that fails (the cloud is down) keeps upload.json as it was, so the retry sends the same body (QA).
    const sent = readFileSync(join(d, "mac", "upload.json"), "utf8");
    const down = await serve(store); const downUrl = down.url; await new Promise<void>((r) => down.server.close(() => r()));
    const failed = await runAsync("upload", downUrl);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toMatch(/could not read the cloud's wrapping key/);
    expect(readFileSync(join(d, "mac", "upload.json"), "utf8")).toBe(sent);
    const good = await serve(store);
    try {
      const r = await runAsync("upload", good.url);
      expect(r.status).toBe(0);
      expect(store.currentList(now())).toBeDefined();
      // A PUT the cloud refuses (the same run again: versions not higher) fails loudly and leaves upload.json alone.
      const again = await runAsync("upload", good.url);
      expect(again.status).toBe(1);
      expect(again.stderr).toMatch(/refused the upload: HTTP 409/);
      expect(readFileSync(join(d, "mac", "upload.json"), "utf8")).toBe(sent);
    } finally { good.server.close(); }
    const other = newWrappingKey();
    const otherStore = new KeyStore({ dbPath: join(d, "cloud", "other.db"), wrappingPrivatePem: other.privatePem, root });
    const bad = await serve(otherStore);
    try {
      const r = await runAsync("upload", bad.url);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/is not the configured one \(.*\); nothing sent/);
      expect(otherStore.highestVersion()).toBe(0);
    } finally { bad.server.close(); }
    expect((await runAsync("upload", "http://example.com")).status).toBe(1); // https only, except 127.0.0.1
  });

  it("daily signs and sends in one go; launchagent prints a valid plist that runs it every 6 hours", async () => {
    const { d, store } = setup();
    const { server } = createCloudServer({ store });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const r = await new Promise<number | null>((res) => require("node:child_process").spawn(process.execPath, [TOOL, "daily", url], { env: { ...process.env, ORCIE_CLOUD_ROOT_DIR: join(d, "mac") }, stdio: "ignore" }).on("close", res));
      expect(r).toBe(0);
      expect(store.currentList(now())).toBeDefined();
    } finally { server.close(); }
    expect(tool(d, "launchagent", "http://orcie.automapal.com").status).toBe(1); // https only
    const p = tool(d, "launchagent", "https://orcie.automapal.com/");
    expect(p.status).toBe(0);
    expect(p.stdout).toContain("<string>com.automapal.cloud-root</string>");
    expect(p.stdout).toContain(`<string>${TOOL}</string><string>daily</string><string>https://orcie.automapal.com</string>`);
    expect(p.stdout.match(/<key>Hour<\/key>/g)).toHaveLength(4);
    expect(p.stdout).toContain(`<string>${join(d, "mac")}</string>`);
    if (process.platform === "darwin") {
      const f = join(d, "agent.plist");
      require("node:fs").writeFileSync(f, p.stdout);
      expect(spawnSync("plutil", ["-lint", f], { encoding: "utf8" }).status).toBe(0);
    }
  });

  it("revoke <kid>: the key is in no new list, the gap is filled, and the run outranks every list signed before", () => {
    const { d, store } = setup();
    tool(d, "sign-lists");
    const first = upload(d);
    expect(store.importRun(first).ok).toBe(true);
    const leaked = payload(first.lists[0]!).keys[0]!.kid;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
    const r = tool(d, "revoke", leaked);
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/release minimum after this revocation: \d+/);
    const second = upload(d);
    for (const t of second.lists) expect(payload(t).keys.map((k) => k.kid)).not.toContain(leaked);
    expect(Math.min(...second.lists.map((t) => payload(t).version))).toBeGreaterThan(Math.max(...first.lists.map((t) => payload(t).version)));
    expect(store.importRun(second).ok).toBe(true);
    expect(payload(store.currentList(now())!.token).keys.map((k) => k.kid)).not.toContain(leaked);
  });

  it("revoke --breach: needs a new wrapping key, refuses the old one, replaces every signing key; the old cloud can't import it", () => {
    const { d, wrap, store } = setup();
    tool(d, "sign-lists");
    const before = upload(d);
    expect(tool(d, "revoke", "--breach", wrap.publicRaw).status).toBe(1); // the current wrapping key
    const fresh2 = newWrappingKey();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
    expect(tool(d, "revoke", "--breach", fresh2.publicRaw).status).toBe(0);
    const after = upload(d);
    expect(after.wrapping_key_id).not.toBe(before.wrapping_key_id);
    const oldKids = new Set(before.keys.map((k) => k.kid));
    for (const t of after.lists) for (const k of payload(t).keys) expect(oldKids.has(k.kid)).toBe(false);
    expect(store.importRun(after)).toEqual({ ok: false, code: "wrapping_key_retired" }); // sealed to the new VM's key only
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
    expect(tool(d, "revoke", "--breach", wrap.publicRaw).status).toBe(1); // a retired wrapping key is never taken back
  });

  it("refuses to run without the wrapping key, a second init or wrapping key, an unsafe key file, and a folder in a git repo", () => {
    const d = fresh();
    expect(tool(d, "init").status).toBe(0);
    expect(tool(d, "init").status).toBe(1);
    const s = tool(d, "sign-lists");
    expect(s.status).toBe(1);
    expect(s.stderr).toMatch(/no wrapping key set/);
    const w = newWrappingKey();
    expect(tool(d, "set-wrapping-key", w.publicRaw).status).toBe(0);
    expect(tool(d, "set-wrapping-key", newWrappingKey().publicRaw).status).toBe(1);
    expect(tool(d, "set-wrapping-key", "short").status).toBe(1);
    chmodSync(join(d, "mac", "root.key"), 0o644);
    expect(tool(d, "sign-lists").stderr).toMatch(/mode 600/);
    chmodSync(join(d, "mac", "root.key"), 0o600);
    chmodSync(join(d, "mac"), 0o777); // a folder others can write to (QA)
    expect(tool(d, "sign-lists").stderr).toMatch(/writable by group or others/);
    chmodSync(join(d, "mac"), 0o700);
    const pre = fresh(); mkdirSync(join(pre, "mac"), { mode: 0o777 }); chmodSync(join(pre, "mac"), 0o777);
    expect(tool(pre, "init").stderr).toMatch(/writable by group or others/);
    const g = fresh();
    execFileSync("git", ["init", "-q", g]);
    const r = spawnSync(process.execPath, [TOOL, "init"], { env: { ...process.env, ORCIE_CLOUD_ROOT_DIR: join(g, "mac") }, encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/inside the git repository/);
  });
});
