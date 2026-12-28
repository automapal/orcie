// D144: the home network's TLS listener. A real server with faked interfaces (as lan-listener.test.ts), a self-signed certificate made
// with openssl, and real TLS connections. Author: automapal-backend-dev-2.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { Ifaces } from "../../src/domain/lan-net.js";
import { loadLanTls } from "../../src/domain/lan-tls-creds.js";

// Every listener test starts a real server, most make certificates with a synchronous openssl call, and several restart it: in the
// full run some outgrew the 20 s default (release 44b48b9a). Same budget as the other end-to-end files. [automapal-orcie-be-4]
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const IP = "192.168.1.20";
const NAME = "h4k2xq.lan.orcie.automapal.com";
const FAKE: Ifaces = { eth0: [{ address: IP, netmask: "255.255.255.0", family: "IPv4", internal: false, cidr: `${IP}/24` }] };
let dir = "", keyDir = "", tlsDir = "", srv: RunningServer | undefined, port = 0;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-tls-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-tlskey-")); tlsDir = mkdtempSync(join(tmpdir(), "orcie-tlspem-"));
  const s = createServer(); await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok)); port = (s.address() as AddressInfo).port; await new Promise<void>((ok) => s.close(() => ok()));
});
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir, tlsDir]) rmSync(d, { recursive: true, force: true }); });

/** A self-signed ECDSA certificate for `name`, valid `days` days from `startDays` days ago, with its key (mode 0600). */
function makeCert(name: string, prefix = "k", days = 2, mode = 0o600): { key: string; cert: string } {
  const key = join(tlsDir, `${prefix}.key`), cert = join(tlsDir, `${prefix}.crt`);
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, "-subj", `/CN=${name}`, "-addext", `subjectAltName=DNS:${name}`, "-days", String(days)], { stdio: "ignore" });
  chmodSync(key, mode);
  return { key, cert };
}
const freePort = async () => { const s = createServer(); await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok)); const p = (s.address() as AddressInfo).port; await new Promise<void>((ok) => s.close(() => ok())); return p; };
const start = (tls: { keyFile: string; certFile: string; twoStep?: "required" | "skip" } | undefined, names?: string[], lanOn = true) => startServer({
  port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), testLogin: true,
  lan: { on: lanOn, port, ...(names ? { names } : {}), test: { ifaces: () => FAKE as never, listenOn: () => "127.0.0.1", sourceCheck: () => ({ ok: true }) }, ...(tls ? { tls: { name: NAME, reloadMs: 100, ...tls } } : {}) },
}).then((s) => { srv = s; return s; });

interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: string }
const send = (secure: boolean, method: string, path: string, headers: Array<[string, string]>, body?: string): Promise<Res> => new Promise((ok, bad) => {
  const o = { host: "127.0.0.1", port, method, path, setHost: false, ...(secure ? { rejectUnauthorized: false } : {}) };
  const cb = (res: import("node:http").IncomingMessage) => { let b = ""; res.setEncoding("utf8"); res.on("data", (d: string) => { b += d; }); res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: b })); };
  const r = secure ? httpsRequest(o, cb) : request(o, cb);
  r.on("error", bad);
  for (const [k, v] of headers) r.appendHeader(k, v);
  if (body !== undefined) { r.setHeader("Content-Length", Buffer.byteLength(body)); r.end(body); } else r.end();
});
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const mint = async () => (await (await fetch(`${srv!.url}/api/local-signin/new?lan=1`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { link: string }).link;
// A deadline from the first try, not a count of tries: under load each try (a TLS connect) can take seconds by itself.
const waitFor = async (f: () => boolean | Promise<boolean>, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timed out"); };
const hostName = (): [string, string] => ["Host", `${NAME}:${port}`];
const hostIp = (): [string, string] => ["Host", `${IP}:${port}`];
/** The leaf certificate's fingerprint a fresh TLS connection to the listener sees. */
const seen = () => new Promise<string>((ok, bad) => {
  const s = tlsConnect({ host: "127.0.0.1", port, rejectUnauthorized: false }, () => { const f = s.getPeerCertificate().fingerprint256; s.destroy(); ok(f); });
  s.setTimeout(5_000, () => { s.destroy(); bad(new Error("no TLS handshake within 5 s")); }); // one stuck try must not eat waitFor's whole deadline
  s.on("error", bad);
});

describe("D144 key and certificate loading", () => {
  const ok = (extra: Partial<Parameters<typeof loadLanTls>[0]> = {}, c = makeCert(NAME)) => loadLanTls({ keyFile: c.key, certFile: c.cert, name: NAME, now: Date.now(), ...extra });
  it("accepts a 0600 key of the running user with a matching certificate for the name", () => {
    const r = ok(); expect(r.ok).toBe(true);
  });
  it("refuses a key with any group or other permission bit", () => {
    for (const mode of [0o644, 0o640, 0o604, 0o660, 0o666, 0o610]) {
      const c = makeCert(NAME, `m${mode.toString(8)}`, 2, mode);
      expect(ok({}, c), mode.toString(8)).toEqual({ ok: false, why: "key_permissions" });
    }
  });
  it("refuses a key that belongs to another user, a symlink, a missing file and a file that is not a key", () => {
    const c = makeCert(NAME);
    expect(ok({ uid: (process.getuid?.() ?? 0) + 1 }, c)).toEqual({ ok: false, why: "key_owner" });
    symlinkSync(c.key, join(tlsDir, "link.key")); expect(ok({}, { key: join(tlsDir, "link.key"), cert: c.cert })).toEqual({ ok: false, why: "key_not_a_file" });
    expect(ok({}, { key: join(tlsDir, "none.key"), cert: c.cert })).toEqual({ ok: false, why: "key_missing" });
    writeFileSync(join(tlsDir, "junk.key"), "not a key", { mode: 0o600 }); expect(ok({}, { key: join(tlsDir, "junk.key"), cert: c.cert })).toEqual({ ok: false, why: "key_invalid" });
  });
  it("refuses a certificate that is for another name, expired, not parseable, or not this key's", () => {
    expect(ok({}, makeCert("other.lan.orcie.automapal.com", "o"))).toEqual({ ok: false, why: "cert_name" });
    const c = makeCert(NAME, "e", 1);
    expect(ok({ now: Date.now() + 3 * 86_400_000 }, c)).toEqual({ ok: false, why: "cert_expired" });
    writeFileSync(join(tlsDir, "bad.crt"), "nope"); expect(ok({}, { key: c.key, cert: join(tlsDir, "bad.crt") })).toEqual({ ok: false, why: "cert_invalid" });
    const other = makeCert(NAME, "x"); expect(ok({}, { key: c.key, cert: other.cert })).toEqual({ ok: false, why: "cert_key_mismatch" });
  });
  it("a refusal carries a code and no byte of either file", () => {
    const c = makeCert(NAME, "s", 2, 0o644); const r = ok({}, c);
    expect(JSON.stringify(r)).not.toContain("PRIVATE KEY"); expect(JSON.stringify(r)).not.toContain(readFileSync(c.key, "utf8").split("\n")[1]!);
  });
});

describe("D144 the TLS listener", () => {
  it("auth methods say lan: true on the plain home-network listener too", async () => {
    await start(undefined);
    expect(JSON.parse((await send(false, "GET", "/api/auth/methods", [hostIp()])).body)).toMatchObject({ lan: true });
  });
  it("auth methods say lan: true on the home-network listener (https and plain) and not on this machine's own page", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    expect(JSON.parse((await send(true, "GET", "/api/auth/methods", [hostName()])).body)).toMatchObject({ google: false, lan: true });
    expect(await (await fetch(`${srv!.url}/api/auth/methods`)).json()).not.toHaveProperty("lan");
  });
  // #184: Google is offered on the home network only where it can finish: the https listener, through the cloud. Author: automapal-orcie-frontend.
  it("#184: auth methods say google on the https home-network listener once the cloud is there, never on the plain one", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    const reg = await (await fetch(`${srv!.url}/api/test/cloud/register`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { available: boolean };
    expect(reg.available).toBe(true);
    expect(JSON.parse((await send(true, "GET", "/api/auth/methods", [hostName()])).body)).toEqual({ google: true, lan: true, automapal: true, memberPassword: true, sources: [{ id: "google", kind: "google", label: "Google", state: "ok" }, { id: "password", kind: "password", label: "Password", state: "ok" }] }); // D149 PR 2; #1632 slice 2 sources [automapal-orcie-be-4]
    expect(await (await fetch(`${srv!.url}/api/auth/methods`)).json()).toEqual({ google: true, sources: [{ id: "google", kind: "google", label: "Google", state: "ok" }, { id: "password", kind: "password", label: "Password", state: "ok" }] });
  });
  it("#184: the plain home-network listener never says google, even with the cloud there", async () => {
    await start(undefined);
    const reg = await (await fetch(`${srv!.url}/api/test/cloud/register`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { available: boolean };
    expect(reg.available).toBe(true);
    expect(JSON.parse((await send(false, "GET", "/api/auth/methods", [hostIp()])).body)).toEqual({ google: false, lan: true, sources: [{ id: "password", kind: "password", label: "Password", state: "ok" }] }); // #1632 slice 2 [automapal-orcie-be-4]
    expect(await (await fetch(`${srv!.url}/api/auth/methods`)).json()).toEqual({ google: true, sources: [{ id: "google", kind: "google", label: "Google", state: "ok" }, { id: "password", kind: "password", label: "Password", state: "ok" }] });
  });
  it("answers TLS on the LAN port, with the one-time link at the certificate's name, a Secure cookie of its own, HSTS, and via=public", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    const link = await mint();
    expect(link.startsWith(`https://${NAME}:${port}/api/lan-signin?token=`)).toBe(true);
    const u = new URL(link);
    const first = await send(true, "GET", u.pathname + u.search, [hostName()]);
    expect(first.status).toBe(303);
    expect(first.headers["strict-transport-security"]).toBe("max-age=31536000");
    const sc = String([first.headers["set-cookie"]].flat()[0]);
    expect(sc).toMatch(/^orcie_lan_tls_sid=/); expect(sc).toContain("Secure"); expect(sc).toContain("HttpOnly"); expect(sc).toContain("SameSite=Strict");
    expect((await send(true, "GET", u.pathname + u.search, [hostName()])).status).toBe(401); // once
    const me = await send(true, "GET", "/api/session", [hostName(), ["Cookie", sc.split(";")[0]!]]);
    expect(me.headers["strict-transport-security"]).toBe("max-age=31536000");
    expect(JSON.parse(me.body).via).toBe("public");
  });
  it("accepts its name and the bound address as Host, nothing else", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    expect((await send(true, "GET", "/api/health", [hostName()])).status).not.toBe(421);
    expect((await send(true, "GET", "/api/health", [hostIp()])).status).not.toBe(421);
    for (const h of [`evil.example:${port}`, `${NAME}:${port + 1}`, `other.lan.orcie.automapal.com:${port}`]) expect((await send(true, "GET", "/api/health", [["Host", h]])).status, h).toBe(421);
  });
  it("without a valid certificate it is plain http, and the certificate's name is no Host there", async () => {
    const c = makeCert(NAME, "k", 2, 0o644); await start({ keyFile: c.key, certFile: c.cert }); // key mode refused
    expect((await mint()).startsWith(`http://${IP}:${port}/`)).toBe(true);
    expect((await send(false, "GET", "/api/health", [hostIp()])).status).not.toBe(421);
    expect((await send(false, "GET", "/api/health", [hostName()])).status).toBe(421); // https-only name
    expect(JSON.stringify((await send(false, "GET", "/api/health", [hostIp()])).headers)).not.toContain("strict-transport-security");
  });
  it("the certificate's name is https-only even when it is also a configured name: plain http never accepts it as a Host", async () => {
    const c = makeCert(NAME, "k", 2, 0o644); await start({ keyFile: c.key, certFile: c.cert }, [NAME, "orcie.home.example"]);
    expect((await send(false, "GET", "/api/health", [hostName()])).status).toBe(421);
    expect((await send(false, "GET", "/api/health", [["Host", `orcie.home.example:${port}`]])).status).not.toBe(421); // other configured names stay
  });
  it("applies the public address's route policy: secrets are not refused as unencrypted, and with twoStep=required two-step is asked first", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert, twoStep: "required" });
    const u = new URL(await mint());
    const sc = String([(await send(true, "GET", u.pathname + u.search, [hostName()])).headers["set-cookie"]].flat()[0]).split(";")[0]!;
    const csrf = JSON.parse((await send(true, "GET", "/api/session", [hostName(), ["Cookie", sc]])).body).csrfToken;
    const r = await send(true, "POST", "/api/vault", [hostName(), ["Cookie", sc], ["Origin", `https://${NAME}:${port}`], ["x-csrf-token", csrf], ["content-type", "application/json"]], "{}");
    expect([r.status, r.body]).toEqual([403, expect.stringContaining("2fa_setup_required")]); // required (the default); never needs_encrypted_connection
  });
  it("by default (owner's decision) the one-time link alone signs the owner in while two-step isn't enrolled, and once it is enrolled the code is asked", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    const u = new URL(await mint());
    const sc = String([(await send(true, "GET", u.pathname + u.search, [hostName()])).headers["set-cookie"]].flat()[0]).split(";")[0]!;
    const csrf = JSON.parse((await send(true, "GET", "/api/session", [hostName(), ["Cookie", sc]])).body).csrfToken;
    const r = await send(true, "POST", "/api/vault", [hostName(), ["Cookie", sc], ["Origin", `https://${NAME}:${port}`], ["x-csrf-token", csrf], ["content-type", "application/json"]], JSON.stringify({ name: "x" }));
    expect(r.status).not.toBe(403); expect(r.body).not.toContain("2fa_setup_required"); expect(r.body).not.toContain("needs_encrypted_connection"); expect(r.body).not.toContain("bad_origin");
    // Enabling two-step later (from Settings or `orcie 2fa enroll`) turns the code on for this address too: the link-only session is now asked.
    const { ownerSession } = await import("../../test-support/browser-auth.js");
    await ownerSession(srv!.url, dir, true);
    expect((await send(true, "GET", "/api/agents", [hostName(), ["Cookie", sc]])).status).toBe(401); // enrolling ends the sessions made before it
    const u2 = new URL(await mint());
    const sc2 = String([(await send(true, "GET", u2.pathname + u2.search, [hostName()])).headers["set-cookie"]].flat()[0]).split(";")[0]!;
    const after = await send(true, "GET", "/api/agents", [hostName(), ["Cookie", sc2]]);
    expect([after.status, after.body]).toEqual([403, expect.stringContaining("2fa_required")]);
  });
  it("swaps a renewed certificate in without a restart", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    const before = await seen();
    const n = makeCert(NAME, "n"); writeFileSync(c.key, readFileSync(n.key)); writeFileSync(c.cert, readFileSync(n.cert)); chmodSync(c.key, 0o600);
    await waitFor(async () => (await seen()) !== before);
    expect((await send(true, "GET", "/api/health", [hostName()])).status).not.toBe(421);
  });
  // #184: Google through the cloud from the home network's https address comes back to that address, built from the server's own
  // certificate name and listener port. Author: automapal-orcie-be-3.
  it("#184: a cloud sign-in started on the TLS listener returns to https://<cert name>:<lan port>, whatever Host the browser sent", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    const reg = await (await fetch(`${srv!.url}/api/test/cloud/register`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { available: boolean };
    expect(reg.available).toBe(true);
    const want = `https://${NAME}:${port}/api/auth/cloud/callback`;
    const startOn = async (secure: boolean, host: [string, string]) => {
      const r = await send(secure, "GET", "/api/auth/google/start", [host]);
      expect(r.status).toBe(302);
      const loc = new URL(String(r.headers["location"]));
      return { loc, pre: String([r.headers["set-cookie"]].flat().find((x) => String(x).startsWith("orcie_pre=")) ?? "").split(";")[0]! };
    };
    for (const h of [hostName(), hostIp()]) {
      const s = await startOn(true, h);
      expect(s.loc.origin + s.loc.pathname).toBe("https://cloud.test.invalid/signin");
      expect(s.loc.searchParams.get("redirect_uri"), h[1]).toBe(want);
    }
    // A forged X-Forwarded-Host changes nothing either.
    const fwd = await send(true, "GET", "/api/auth/google/start", [hostIp(), ["X-Forwarded-Host", "evil.example"]]);
    expect(new URL(String(fwd.headers["location"])).searchParams.get("redirect_uri")).toBe(want);
    // The round trip: the cloud's callback on that listener signs the browser in (pending, as a new person).
    const s = await startOn(true, hostName());
    const q = new URLSearchParams({ state: s.loc.searchParams.get("state")!, sub: "pairwise-ada", email: "ada@example.com" });
    const cb = ((await (await fetch(`${srv!.url}/api/test/cloud/authorize?${q}`, { headers: { authorization: `Bearer ${token()}` } })).json()) as { callback: string }).callback;
    const back = await send(true, "GET", cb, [hostName(), ["Cookie", s.pre]]);
    expect(back.status).toBe(302);
    expect(String(back.headers["location"])).not.toContain("signin=failed");
    // This machine's own page and the plain listener keep the loopback callback.
    const local = await fetch(`${srv!.url}/api/auth/google/start`, { redirect: "manual" });
    expect(new URL(local.headers.get("location")!).searchParams.get("redirect_uri")).toBe(`http://127.0.0.1:${new URL(srv!.url).port}/api/auth/cloud/callback`);
  });
  // D149: the owner bound by an Automapal email account (D143, idp:<uid>) is the owner on the home network's https address too,
  // and their stray request from before goes. Author: automapal-orcie-be-3.
  it("D149: an email-only owner signing in through the cloud on the TLS listener is the owner, and their stray request is removed", async () => {
    const { openSqlitePeople, OWNER_ID } = await import("../../src/adapters/sqlite-people.js");
    openSqlitePeople(dir, "default", new Date()).setSub(OWNER_ID, "idp:uid-own", "owner@example.com");
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    await fetch(`${srv!.url}/api/test/cloud/register`, { method: "POST", headers: { authorization: `Bearer ${token()}` } });
    const signIn = async (q: Record<string, string>) => {
      const st = await send(true, "GET", "/api/auth/google/start", [hostName()]);
      const pre = String([st.headers["set-cookie"]].flat().find((x) => String(x).startsWith("orcie_pre=")) ?? "").split(";")[0]!;
      const state = new URL(String(st.headers["location"])).searchParams.get("state")!;
      const cb = ((await (await fetch(`${srv!.url}/api/test/cloud/authorize?${new URLSearchParams({ state, ...q })}`, { headers: { authorization: `Bearer ${token()}` } })).json()) as { callback: string }).callback;
      const back = await send(true, "GET", cb, [hostName(), ["Cookie", pre]]);
      const sid = String([back.headers["set-cookie"]].flat().find((x) => String(x).startsWith("orcie_lan_tls_sid=")) ?? "").split(";")[0]!;
      if (!sid) return {};
      return JSON.parse((await send(true, "GET", "/api/session", [hostName(), ["Cookie", sid]])).body) as Record<string, unknown>;
    };
    expect((await signIn({ sub: "pairwise-o", email: "owner@example.com" }))["role"]).not.toBe("owner"); // no token: a request, as before
    const pending = () => openSqlitePeople(dir, "default", new Date()).list().filter((x) => x.state === "pending").map((x) => x.googleSub);
    expect(pending()).toEqual(["cloud:pairwise-o"]);
    expect(await signIn({ sub: "pairwise-o", email: "owner@example.com", idp_uid: "uid-own" })).toMatchObject({ role: "owner", personId: OWNER_ID });
    expect(pending()).toEqual([]);
    // Another account's token is never the owner here either.
    expect((await signIn({ sub: "pairwise-e", email: "eve@example.com", idp_uid: "uid-eve" }))["personId"]).not.toBe(OWNER_ID);
  });
  // D149 PR 2: the owner's own email with no Orcie password is told which button to use, on the https home-network address only
  // (lead nit on e5022c2b); the local page says bad_credentials (the public one: signin/d109-password.test.ts). Author: automapal-orcie-be-3.
  it("D149 PR 2: signs_in_with_automapal / signs_in_with_google answer only on the TLS listener", async () => {
    const { openSqlitePeople, OWNER_ID } = await import("../../src/adapters/sqlite-people.js");
    const ppl = openSqlitePeople(dir, "default", new Date()); ppl.setSub(OWNER_ID, "idp:uid-own", "owner@example.com"); ppl.close();
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    const body = JSON.stringify({ email: "Owner@Example.com", password: "a long enough password" });
    const tls = async (email = "Owner@Example.com") => JSON.parse((await send(true, "POST", "/api/auth/password", [hostName(), ["Origin", `https://${NAME}:${port}`], ["content-type", "application/json"]], JSON.stringify({ email, password: "a long enough password" }))).body).code;
    expect(await tls()).toBe("signs_in_with_automapal");
    expect(await tls("nobody@example.com")).toBe("bad_credentials");
    expect(((await (await fetch(`${srv!.url}/api/auth/password`, { method: "POST", headers: { "content-type": "application/json" }, body })).json()) as any).code).toBe("bad_credentials");
    await srv!.stop(); srv = undefined;
    const p2 = openSqlitePeople(dir, "default", new Date()); p2.setSub(OWNER_ID, "google-sub-own", "owner@example.com"); p2.close();
    await start({ keyFile: c.key, certFile: c.cert });
    await waitFor(async () => { try { await seen(); return true; } catch { return false; } }); // the TLS listener is up again (on a Mac it lags the restart)
    expect(await tls()).toBe("signs_in_with_google");
  });
});

describe("D144 the local reads setup and `orcie lan` use", () => {
  const local = async (q: string) => (await fetch(`${srv!.url}/api/local-signin/new?${q}`, { method: "POST", headers: { authorization: `Bearer ${token()}` } }));
  it("lan-tls=1 reports whether the listener serves https without minting a link; lan=1 says whether its link is https", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    const st = await (await local("lan-tls=1")).json() as { on: boolean; https: boolean; port: number; tls: { state: string } };
    expect([st.on, st.https, st.port, st.tls.state]).toEqual([true, true, port, "none"]); // no cloud in this test: nothing to order
    expect(JSON.stringify(st)).not.toContain("token=");
    expect((st as unknown as { linked: boolean }).linked).toBe(false); // no cloud registration here: the CLI says "needs linking" at once
    expect(((await (await local("lan=1")).json()) as { https: boolean }).https).toBe(true);
    expect((await local("lan-tls=1")).status).toBe(200);
    expect((await fetch(`${srv!.url}/api/local-signin/new?lan-tls=1`, { method: "POST" })).status).toBe(401); // the service token is needed
  });
  it("without a certificate: https=false, and the link is plain", async () => {
    const c = makeCert(NAME, "k", 2, 0o644); await start({ keyFile: c.key, certFile: c.cert });
    expect(((await (await local("lan-tls=1")).json()) as { https: boolean }).https).toBe(false);
    expect(((await (await local("lan=1")).json()) as { https: boolean; link: string }).https).toBe(false);
  });
});

describe("D144 turning the home network off", () => {
  it("ends a TLS session: after `lan off` and `lan on` its cookie is no session", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    const u = new URL(await mint());
    const sc = String([(await send(true, "GET", u.pathname + u.search, [hostName()])).headers["set-cookie"]].flat()[0]).split(";")[0]!;
    expect((await send(true, "GET", "/api/session", [hostName(), ["Cookie", sc]])).status).toBe(200);
    const auth = { authorization: `Bearer ${token()}`, "content-type": "application/json" };
    expect((await fetch(`${srv!.url}/api/listeners`, { method: "POST", headers: auth, body: JSON.stringify({ lan: null }) })).status).toBe(200);
    expect((await fetch(`${srv!.url}/api/listeners`, { method: "POST", headers: auth, body: JSON.stringify({ lan: { port } }) })).status).toBe(200);
    await waitFor(async () => { try { await seen(); return true; } catch { return false; } });
    expect((await send(true, "GET", "/api/session", [hostName(), ["Cookie", sc]])).status).toBe(401);
  });
});

// D149 PR 2 [automapal-orcie-be-3]: the https home-network session lasts 30 days from its last use and survives a restart.
describe("D149 PR 2 the https home-network session is remembered", () => {
  const clock = (advanceMs: number) => fetch(`${srv!.url}/api/test/clock`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify({ advanceMs }) });
  const signIn = async () => { const u = new URL(await mint()); const r = await send(true, "GET", u.pathname + u.search, [hostName()]); return String([r.headers["set-cookie"]].flat()[0]); };
  const H = 3600_000, D = 24 * H;
  it("the cookie says 30 days, the session outlives plain http's 2 hours, renews on use, and ends after 30 idle days", async () => {
    const c = makeCert(NAME, "k", 365); // the clock moves ~90 days: the certificate must still be valid then, or the listener goes plain
    await start({ keyFile: c.key, certFile: c.cert });
    const sc = await signIn();
    expect(sc).toContain("Max-Age=2592000");
    const cookie = sc.split(";")[0]!;
    expect((await clock(3 * H)).status).toBe(200);
    const later = await send(true, "GET", "/api/session", [hostName(), ["Cookie", cookie]]);
    expect(later.status).toBe(200); // past 2 h absolute and 20 min idle
    const renewed = String([later.headers["set-cookie"]].flat().find((x) => String(x).startsWith("orcie_lan_tls_sid=")) ?? "");
    expect(renewed.split(";")[0]).toBe(cookie); expect(renewed).toContain("Max-Age=2592000");
    await clock(29 * D);
    expect((await send(true, "GET", "/api/session", [hostName(), ["Cookie", cookie]])).status).toBe(200); // 29 days after the last use, 29+ after sign-in
    await clock(29 * D);
    expect((await send(true, "GET", "/api/session", [hostName(), ["Cookie", cookie]])).status).toBe(200); // sliding: 58 days after sign-in
    await clock(30 * D + H);
    expect((await send(true, "GET", "/api/session", [hostName(), ["Cookie", cookie]])).status).toBe(401);
  });
  it("plain-http home-network sessions keep 2 hours at most", async () => {
    await start(undefined);
    const u = new URL(await mint());
    const cookie = String([(await send(false, "GET", u.pathname + u.search, [hostIp()])).headers["set-cookie"]].flat()[0]);
    expect(cookie).toContain("Max-Age=7200");
    await clock(15 * 60_000); expect((await send(false, "GET", "/api/session", [hostIp(), ["Cookie", cookie.split(";")[0]!]])).status).toBe(200);
    await clock(15 * 60_000); await clock(15 * 60_000); await clock(15 * 60_000); await clock(15 * 60_000); await clock(15 * 60_000); await clock(15 * 60_000); await clock(15 * 60_000);
    expect((await send(false, "GET", "/api/session", [hostIp(), ["Cookie", cookie.split(";")[0]!]])).status).toBe(401);
  });
  it("survives a service restart on the same data directory (`lan off` still ends it: see \"ends a TLS session\" above)", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    const cookie = (await signIn()).split(";")[0]!;
    await srv!.stop(); srv = undefined;
    await start({ keyFile: c.key, certFile: c.cert });
    await waitFor(async () => { try { await seen(); return true; } catch { return false; } });
    expect((await send(true, "GET", "/api/session", [hostName(), ["Cookie", cookie]])).status).toBe(200);
  });
  // #82 (lead on e5022c2b): `orcie lan off` or a port change made while Orcie is stopped only saves the setting; the next start ends
  // the sessions the stop kept, so a later `lan on` never brings an old cookie back.
  const tlsUp = () => waitFor(async () => { try { await seen(); return true; } catch { return false; } });
  it("#82: stop, `lan off` while stopped, start, then `lan on`: the old cookie is no session", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    const cookie = (await signIn()).split(";")[0]!;
    await srv!.stop(); srv = undefined;
    await start({ keyFile: c.key, certFile: c.cert }, undefined, false); // the saved setting: off
    const auth = { authorization: `Bearer ${token()}`, "content-type": "application/json" };
    expect((await fetch(`${srv!.url}/api/listeners`, { method: "POST", headers: auth, body: JSON.stringify({ lan: { port } }) })).status).toBe(200);
    await tlsUp();
    expect((await send(true, "GET", "/api/session", [hostName(), ["Cookie", cookie]])).status).toBe(401);
    expect((await send(true, "GET", "/api/session", [hostName(), ["Cookie", (await signIn()).split(";")[0]!]])).status).toBe(200); // a new sign-in works
  });
  it("#82: stop, a port change while stopped, start: the old cookie is no session on the new port, nor back on the old one", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    const cookie = (await signIn()).split(";")[0]!;
    const first = port;
    await srv!.stop(); srv = undefined;
    port = await freePort();
    await start({ keyFile: c.key, certFile: c.cert }); await tlsUp();
    expect((await send(true, "GET", "/api/session", [hostName(), ["Cookie", cookie]])).status).toBe(401);
    await srv!.stop(); srv = undefined;
    port = first;
    await start({ keyFile: c.key, certFile: c.cert }); await tlsUp();
    expect((await send(true, "GET", "/api/session", [hostName(), ["Cookie", cookie]])).status).toBe(401);
  });
});

describe("D144 the plain and TLS listeners share nothing a sniffer could replay (QA on 625dafc5)", () => {
  it("a session made on plain-http LAN is no session on TLS, and a one-time link made for http fails there without being spent", async () => {
    const c = makeCert(NAME, "k", 2, 0o644); await start({ keyFile: c.key, certFile: c.cert }); // plain until the key is fixed
    const plainLink = new URL(await mint());
    const plainCookie = String([(await send(false, "GET", plainLink.pathname + plainLink.search, [hostIp()])).headers["set-cookie"]].flat()[0]).split(";")[0]!;
    expect((await send(false, "GET", "/api/session", [hostIp(), ["Cookie", plainCookie]])).status).toBe(200);
    const spare = new URL(await mint()); // a second http link, not used yet
    chmodSync(c.key, 0o600); await waitFor(async () => { try { await seen(); return true; } catch { return false; } });
    // The sniffed cookie, under its own name or the TLS one, with either Host
    const val = plainCookie.slice(plainCookie.indexOf("=") + 1);
    for (const n of ["orcie_lan_sid", "orcie_lan_tls_sid"]) for (const h of [hostName(), hostIp()]) expect((await send(true, "GET", "/api/session", [h, ["Cookie", `${n}=${val}`]])).status, `${n} ${h[1]}`).toBe(401);
    expect((await send(true, "GET", spare.pathname + spare.search, [hostName()])).status).toBe(401); // the http link is no link on TLS
  });
  it("a one-time link made for TLS fails on plain http", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    const tlsLink = new URL(await mint());
    chmodSync(c.key, 0o644); await waitFor(async () => { try { await seen(); return false; } catch { return true; } }); // refused now: plain http
    expect((await send(false, "GET", tlsLink.pathname + tlsLink.search, [hostIp()])).status).toBe(401);
  });
  it("a session made on TLS is no session on plain http either", async () => {
    const c = makeCert(NAME); await start({ keyFile: c.key, certFile: c.cert });
    const u = new URL(await mint());
    const tlsCookie = String([(await send(true, "GET", u.pathname + u.search, [hostName()])).headers["set-cookie"]].flat()[0]).split(";")[0]!;
    const val = tlsCookie.slice(tlsCookie.indexOf("=") + 1);
    chmodSync(c.key, 0o644); await waitFor(async () => { try { await seen(); return false; } catch { return true; } });
    for (const n of ["orcie_lan_sid", "orcie_lan_tls_sid"]) expect((await send(false, "GET", "/api/session", [hostIp(), ["Cookie", `${n}=${val}`]])).status, n).toBe(401);
  });
});

describe("D144 main.ts wiring (source pins: main.ts isn't importable in a test)", () => {
  const main = readFileSync(join(import.meta.dirname, "..", "..", "src", "main.ts"), "utf8");
  it("ORCIE_LAN_TLS_TWOSTEP=required forces two-step, anything else leaves it not forced; the key and chain live in <data>/lan-tls", () => {
    expect(main).toContain('env["ORCIE_LAN_TLS_TWOSTEP"] === "required" ? "required" as const : "skip" as const');
    expect(main).toContain('dir: join(dataDir, "lan-tls")');
  });
});

describe("D144 unlink and a lost name take the HTTPS key and chain with them (source pin: the server's Disconnect isn't driven here)", () => {
  it("c1CertForget also forgets the lan orderer", () => {
    const srvSrc = readFileSync(join(import.meta.dirname, "..", "..", "src", "adapters", "http", "server.ts"), "utf8");
    const line = srvSrc.split("\n").find((l) => l.includes("const c1CertForget = "))!;
    expect(line).toContain("lanTlsOrderer?.forget()");
  });
});
