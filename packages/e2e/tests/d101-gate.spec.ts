import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, request as pwRequest, test, type APIRequestContext } from "@playwright/test";
import { startLocalCloud, type LocalCloud } from "./local-cloud";
import { ownServer, type OwnServer } from "./own-server";

// D101 gate (owner #98, o3): Orcie-to-Orcie linking on the local test cloud, end to end through the owner routes of real instances.
// Order matters (one open invite per pair on the cloud): C first invites while still unlinked (no_name), then links; A invites B
// and C, B declines, and A's two rows must look the same; A invites B again (already_open); A withdraws its invite to C and C invites A, both sides read
// the same code, and one Accept on A links them with one pairing_approved row. The test fails, never skips, when the instance has no pairing store.
type Invite = { id: string; direction: "out" | "in"; name: string; state: string; code?: string; expiresAt?: string };
type Owner = { request: APIRequestContext; csrf: string };
const POLL = { ORCIE_TEST_PAIRING_POLL_MS: "200" };

const list = async (o: Owner) => {
  const r = await o.request.get("/api/peers/invites");
  expect(r.status(), await r.text()).toBe(200);
  return ((await r.json()) as { invites: Invite[] }).invites;
};
const post = (o: Owner, route: string, data: unknown = {}) => o.request.post(route, { data, headers: { "x-csrf-token": o.csrf } });
const auditKinds = async (o: Owner) => {
  const r = await o.request.get("/api/audit?limit=500");
  expect(r.status()).toBe(200);
  return ((await r.json()) as { entries: { kind: string; detail: string }[] }).entries;
};
const sameShape = (x: Invite) => { const { id: _i, name: _n, expiresAt: _e, code: _c, ...rest } = x; return rest; };

test.describe("D101 gate: two Orcies link by name on the local test cloud", () => {
  test.describe.configure({ mode: "serial" });
  let lc: LocalCloud;
  let a: OwnServer, b: OwnServer, c: OwnServer;
  let A: Owner, B: Owner, C: Owner;
  test.beforeAll(async () => {
    lc = await startLocalCloud();
    a = ownServer("d101-g-a", { ...lc.env(), ...POLL }); b = ownServer("d101-g-b", { ...lc.env(), ...POLL }); c = ownServer("d101-g-c", { ...lc.env(), ...POLL });
    await a.setup(); await b.setup(); await c.setup();
    await lc.link(a, "d101-alpha"); await lc.link(b, "d101-bravo");
    A = await a.owner(); B = await b.owner(); C = await c.owner();
  });
  test.afterAll(async () => { for (const s of [a, b, c]) await s?.teardown(); await lc?.stop(); });

  test("the owner's session offers invites (a pairing store is wired)", async () => {
    for (const o of [A, B, C]) {
      const s = (await (await o.request.get("/api/session")).json()) as { features?: { invites?: boolean } };
      expect(s.features?.invites, "features.invites: the server runs without a pairing store").toBe(true);
    }
  });

  test("an Orcie with no name of its own gets no_name, and nothing reaches the cloud", async () => {
    const r = await post(C, "/api/peers/invites", { name: "d101-alpha" });
    expect(r.status()).toBe(409);
    expect(((await r.json()) as { error: string }).error).toBe("no_name");
    expect(await list(A)).toEqual([]);
  });

  test("with 2FA set up, an owner session that has not passed it is refused by every invite route", async () => {
    // A's owner has 2FA (a.owner() enrolled it). A fresh owner login, with no 2FA step, must not reach the invite routes.
    const fresh = await pwRequest.newContext({ baseURL: a.base() });
    try {
      const token = readFileSync(join(a.dataDir(), "service-token"), "utf8").trim();
      expect((await fresh.post("/api/test/login", { data: { as: "owner" }, headers: { authorization: `Bearer ${token}` } })).status()).toBe(200);
      const csrf = ((await (await fresh.get("/api/session")).json()) as { csrfToken: string }).csrfToken;
      const h = { "x-csrf-token": csrf };
      const calls = [fresh.get("/api/peers/invites"), fresh.post("/api/peers/invites", { data: { name: "d101-bravo" }, headers: h }),
        fresh.post("/api/peers/invites/x1/accept", { data: {}, headers: h }), fresh.post("/api/peers/invites/x1/decline", { data: {}, headers: h }),
        fresh.delete("/api/peers/invites/x1", { headers: h })];
      for (const r of await Promise.all(calls)) {
        expect(r.status(), `${r.url()}: ${await r.text()}`).toBe(403);
        expect(((await r.json()) as { error: string }).error).toMatch(/2fa/i);
      }
      expect((await list(A)).filter((i) => i.name === "d101-bravo")).toEqual([]);
    } finally { await fresh.dispose(); }
  });

  test("a declined invite looks the same to the sender as one nobody answered", async () => {
    await lc.link(c, "d101-charlie");
    for (const n of ["d101-bravo", "d101-charlie"]) expect((await post(A, "/api/peers/invites", { name: n })).status()).toBe(201);
    await expect.poll(async () => (await list(B)).filter((i) => i.direction === "in" && i.state === "code").length, { timeout: 15_000 }).toBe(1);
    await expect.poll(async () => (await list(A)).filter((i) => i.direction === "out" && i.state === "code").length, { timeout: 15_000 }).toBe(2);
    const toB = (await list(B)).find((i) => i.direction === "in")!;
    expect((await post(B, `/api/peers/invites/${toB.id}/decline`)).status()).toBe(204);
    for (let round = 0; round < 3; round++) {
      await new Promise((r) => setTimeout(r, 600));
      const out = (await list(A)).filter((i) => i.direction === "out");
      const [rb, rc] = [out.find((i) => i.name === "d101-bravo")!, out.find((i) => i.name === "d101-charlie")!];
      expect(rb && rc, JSON.stringify(out)).toBeTruthy();
      // Each receiver's Orcie answers the invite on its own (respond), so both read `code` whatever B's owner did (lead's ruling).
      expect(sameShape(rb)).toEqual(sameShape(rc));
      for (const r of [rb, rc]) { expect(r.state).toBe("code"); expect(r.code).toMatch(/^\d{6}$/); }
      // expiresAt is the instance's app clock + 7 days; owner() moves that clock 30 s per call, so allow a few minutes.
      for (const r of [rb, rc]) expect(Math.abs(Date.parse(r.expiresAt ?? "") - (Date.now() + 7 * 86_400_000)), r.expiresAt).toBeLessThan(5 * 60_000);
    }
    const again = await post(A, "/api/peers/invites", { name: "d101-bravo" });
    expect(again.status()).toBe(409);
    expect(((await again.json()) as { error: string }).error).toBe("already_open");
  });

  test("invite by name: both sides show the same code; one Accept links them with one audit row", async () => {
    // One open invite per pair, either direction: A withdraws its invite to C first (the cloud frees the slot), then C invites A.
    const early = await post(C, "/api/peers/invites", { name: "d101-alpha" }); // the pair is taken while A's invite to C is open
    expect(early.status(), await early.text()).toBe(409);
    expect(((await early.json()) as { error: string }).error).toBe("already_open");
    const toC = (await list(A)).find((i) => i.direction === "out" && i.name === "d101-charlie")!;
    expect((await A.request.delete(`/api/peers/invites/${toC.id}`, { headers: { "x-csrf-token": A.csrf } })).status()).toBe(204);
    const sent = await post(C, "/api/peers/invites", { name: "d101-alpha" });
    expect(sent.status(), await sent.text()).toBe(201);
    const codeOf = async (o: Owner, dir: "in" | "out", name: string) =>
      (await list(o)).find((i) => i.direction === dir && i.name === name && i.state === "code")?.code;
    await expect.poll(() => codeOf(A, "in", "d101-charlie"), { timeout: 15_000 }).toMatch(/^\d{6}$/);
    await expect.poll(() => codeOf(C, "out", "d101-alpha"), { timeout: 15_000 }).toMatch(/^\d{6}$/);
    expect(await codeOf(A, "in", "d101-charlie")).toBe(await codeOf(C, "out", "d101-alpha"));

    const inv = (await list(A)).find((i) => i.direction === "in" && i.name === "d101-charlie" && i.state === "code")!;
    const [r1, r2] = await Promise.all([post(A, `/api/peers/invites/${inv.id}/accept`), post(A, `/api/peers/invites/${inv.id}/accept`)]);
    expect([r1.status(), r2.status()].sort()).toEqual([200, 200]);
    await expect.poll(async () => (await list(A)).find((i) => i.id === inv.id)?.state, { timeout: 15_000 }).toBe("paired");
    await expect.poll(async () => (await list(C)).find((i) => i.direction === "out" && i.name === "d101-alpha" && i.state !== "cancelled")?.state, { timeout: 15_000 }).toBe("paired");
    const approved = (await auditKinds(A)).filter((e) => e.kind === "access.sensitive" && e.detail.startsWith("pairing_approved"));
    expect(approved, JSON.stringify(approved)).toHaveLength(1);
    expect(approved[0]!.detail).toContain("d101-charlie");
  });
});
