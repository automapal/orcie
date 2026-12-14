import { expect, test } from "@playwright/test";
import { startLocalCloud, type LocalCloud } from "./local-cloud";
import { ownServer, type OwnServer } from "./own-server";

// D97(a) slice 3, end to end: an instance linked to a local cloud (real cloud routes, the relay's TLS front) orders a certificate for its
// name, installs it, reconnects its tunnel saying `passthrough`, and from then on a visitor's TLS is answered with the instance's own
// certificate, not the relay's. The cloud's ACME and DNS are stand-ins (the throwaway CA signs the instance's CSR); the rest is real.
// Author: automapal-backend-dev-2.
test.describe("D97(a): the instance's own certificate", () => {
  test.describe.configure({ mode: "serial" });
  let lc: LocalCloud;
  let a: OwnServer;
  test.beforeAll(async () => {
    lc = await startLocalCloud({ certs: { delayMs: 8_000 } });
    a = ownServer("d97a-cert-a", lc.env());
    await a.setup();
  });
  test.afterAll(async () => { await a?.teardown(); await lc?.stop(); });

  test("after linking, the instance gets its own certificate and a visitor is served by the instance's key, not the relay's", async () => {
    const { request } = await a.owner();
    await lc.link(a, "d97a-cert");
    // The instance then orders, installs, and reconnects its tunnel with passthrough: without that reconnect the serial below would stay 0A.
    // The tunnel is up and carries no certificate yet: the visitor sees the relay's own (serial 0A). The certificate comes ~8 s later.
    expect((await lc.visit("d97a-cert", "/api/health")).serial).toBe("0A");
    const certNow = async () => ((await (await request.get("/api/cloud")).json()) as { cert?: { state?: string; error?: string } }).cert;
    await expect.poll(async () => { const c = await certNow(); return c?.state === "error" ? `error: ${c.error}` : c?.state; }, { timeout: 60_000 }).toBe("active");
    const c = (await (await request.get("/api/cloud")).json()) as { cert?: { fingerprint?: string; notAfter?: string } };
    expect(c.cert?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    await expect.poll(async () => (await lc.visit("d97a-cert", "/api/health")).serial, { timeout: 30_000 }).not.toBe("0A");
    const r = await lc.visit("d97a-cert", "/api/health");
    expect(r.status).toBe(200);
    expect(lc.journal().some((l) => JSON.stringify(l).includes("ip_unknown"))).toBe(false);
  });
});
