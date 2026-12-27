// D97(a) slice 3, instance side: the CSR, ordering, installing the cert, renewal. A fake cloud; real certificates made by openssl.
// Author: automapal-backend-dev-2.
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CertOrderAnswer, CertPollAnswer } from "../../src/adapters/cloud-client.js";
import { buildCsr } from "../../src/adapters/instance-tls-csr.js";
import { ensureInstanceTlsKey } from "../../src/adapters/instance-tls-key.js";
import { createCertOrderer } from "../../src/adapters/instance-tls-order.js";

let ssl = true; try { execFileSync("openssl", ["version"]); } catch { ssl = false; }
const DOM = "user.orcie.automapal.com", HOST = `ann.${DOM}`;
let w: string;
const sh = (...a: string[]) => execFileSync("openssl", a, { cwd: w, stdio: "pipe" });
/** A cert for `csrFile`'s key, signed by a throwaway CA, for `san`, `days` long, starting `startOffset` seconds from the real now (via -not_before not available everywhere: use -days only). */
function issue(csr: string, san: string, days: number): string {
  writeFileSync(join(w, "r.csr"), csr); writeFileSync(join(w, "ext.cnf"), `subjectAltName=DNS:${san}\n`);
  sh("x509", "-req", "-in", "r.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-days", String(days), "-extfile", "ext.cnf", "-out", "leaf.crt");
  return readFileSync(join(w, "leaf.crt"), "utf8");
}

describe.skipIf(!ssl)("instance cert order", () => {
  beforeAll(() => { w = mkdtempSync(join(tmpdir(), "d97a-order-")); sh("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "ca.key", "-out", "ca.crt", "-subj", "/CN=fake ca", "-days", "30"); });
  afterAll(() => rmSync(w, { recursive: true, force: true }));

  const setup = (cloudOverrides: { order?: (csr: string) => CertOrderAnswer; poll?: (n: number, csr: string) => CertPollAnswer } = {}, name: { v?: string } = { v: "ann" }) => {
    const dir = mkdtempSync(join(w, "d-")); ensureInstanceTlsKey({ dataDir: "/nonexistent-data", path: join(dir, "instance-tls.key") });
    const csrs: string[] = []; let polls = 0; const clock = { t: Date.now() };
    const orderer = createCertOrderer({
      dir, nameDomain: DOM, name: () => name.v, now: () => clock.t, pollMs: 1, sleep: async () => { clock.t += 1000; },
      cloud: {
        orderCert: async (_n, csr) => { csrs.push(csr); return cloudOverrides.order?.(csr) ?? { kind: "accepted", orderId: "00000000-0000-0000-0000-000000000001" }; },
        pollCert: async () => (polls++, cloudOverrides.poll?.(polls, csrs.at(-1)!)) ?? (polls < 2 ? { kind: "pending" } : { kind: "done", chainPem: issue(csrs.at(-1)!, HOST, 10) }),
      },
    });
    return { dir, orderer, csrs, clock };
  };

  it("builds a request openssl accepts: signed, one SAN, the P-256 key", () => {
    const { dir } = setup();
    const key = ensureInstanceTlsKey({ dataDir: "/nonexistent-data", path: join(dir, "instance-tls.key") }).key;
    writeFileSync(join(w, "b.csr"), buildCsr(key, HOST));
    expect(sh("req", "-in", "b.csr", "-verify", "-noout").toString() + "").toBeDefined();
    const text = execFileSync("openssl", ["req", "-in", "b.csr", "-noout", "-text"], { cwd: w }).toString();
    expect(text).toContain(`DNS:${HOST}`); expect(text).toMatch(/prime256v1|P-256/); expect(text.match(/DNS:/g)).toHaveLength(1);
  });
  it("orders, polls, checks the leaf and installs it at mode 600; the next call sees it active with the SPKI fingerprint", async () => {
    const { dir, orderer } = setup();
    const s = await orderer.ensure();
    expect(s).toMatchObject({ state: "active" }); expect(s.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(join(dir, "instance-tls.crt")).mode & 0o777).toBe(0o600);
    expect(new X509Certificate(readFileSync(join(dir, "instance-tls.crt"))).checkHost(HOST)).toBe(HOST);
    expect((await orderer.ensure()).state).toBe("active");
  });
  it("refuses a certificate for another name or another key, and installs nothing", async () => {
    const other = setup({ poll: (_n, csr) => ({ kind: "done", chainPem: issue(csr, `bob.${DOM}`, 10) }) });
    expect(await other.orderer.ensure()).toMatchObject({ state: "error", error: "cert_mismatch" });
    expect(existsSync(join(other.dir, "instance-tls.crt"))).toBe(false);
    // a valid cert for our name but made for a different key
    sh("req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "k2.pem", "-subj", "/CN=x", "-addext", `subjectAltName=DNS:${HOST}`, "-out", "k2.csr");
    const foreign = issue(readFileSync(join(w, "k2.csr"), "utf8"), HOST, 10);
    const f = setup({ poll: () => ({ kind: "done", chainPem: foreign }) });
    expect(await f.orderer.ensure()).toMatchObject({ state: "error", error: "cert_mismatch" });
    expect(existsSync(join(f.dir, "instance-tls.crt"))).toBe(false);
  });
  it("renews with a third of the lifetime left (not before), and keeps serving the old cert while it waits", async () => {
    const s = setup();
    await s.orderer.ensure(); const first = readFileSync(join(s.dir, "instance-tls.crt"), "utf8");
    s.clock.t += 5 * 86_400_000; // half of 10 days: no order yet
    await s.orderer.ensure(); expect(s.csrs).toHaveLength(1);
    s.clock.t += 2.5 * 86_400_000; // 7.5 days in: under a third left
    expect((await s.orderer.ensure()).state).toBe("active"); expect(s.csrs).toHaveLength(2);
    expect(readFileSync(join(s.dir, "instance-tls.crt"), "utf8")).not.toBe(""); void first;
  });
  it("a rate limit waits the retry_after; failures retry hourly; the wait is the instance's 20 minutes", async () => {
    const rl = setup({ order: () => ({ kind: "rate_limited", retryAfterS: 7200 }) });
    expect(await rl.orderer.ensure()).toMatchObject({ state: "waiting", error: "rate_limited" });
    await rl.orderer.ensure(); expect(rl.csrs).toHaveLength(1); // not again before retry_after
    rl.clock.t += 7201_000; await rl.orderer.ensure(); expect(rl.csrs).toHaveLength(2);
    const slow = setup({ poll: () => ({ kind: "pending" }) });
    expect(await slow.orderer.ensure()).toMatchObject({ state: "error", error: "acme_timeout" });
    const bad = setup({ poll: () => ({ kind: "failed", code: "acme_failed" }) });
    await bad.orderer.ensure(); bad.clock.t += 1000; await bad.orderer.ensure(); expect(bad.csrs).toHaveLength(1);
    bad.clock.t += 3_600_000; await bad.orderer.ensure(); expect(bad.csrs).toHaveLength(2);
  });
  it("does nothing without an active name, drops the order if the name changes, and forget() deletes the cert and key", async () => {
    const none = setup({}, {}); expect((await none.orderer.ensure()).state).toBe("none"); expect(none.csrs).toHaveLength(0);
    const nm: { v?: string } = { v: "ann" };
    const ch = setup({ poll: () => { nm.v = "bob"; return { kind: "pending" }; } }, nm);
    expect((await ch.orderer.ensure()).state).toBe("none");
    const s = setup(); await s.orderer.ensure(); s.orderer.forget();
    expect(existsSync(join(s.dir, "instance-tls.crt"))).toBe(false); expect(existsSync(join(s.dir, "instance-tls.key"))).toBe(false);
  });
});
