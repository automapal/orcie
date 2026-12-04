import http from "node:http";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { CSRF, PORT, serviceToken, signInAsOwner } from "./helpers";

// L2.2, people and sessions (spec 04 section 1), scenario 12: disabling a member ends their live stream within seconds.
// Black box over HTTP against the suite's server. A person other than the owner is signed in with the test control
// POST /api/test/login {as: "person", email}, which stands in for a Google sign-in (the Google flow itself is checked
// against a fake issuer in the server's own tests). Written before the server: marked as expected to fail until it lands.
const PENDING = "L2.2 people server not on main yet";

async function signInAsPerson(ctx: APIRequestContext, email: string) {
  const r = await ctx.post("/api/test/login", { data: { as: "person", email }, headers: { authorization: `Bearer ${serviceToken()}` } });
  expect(r.status(), await r.text()).toBe(200);
  const s = await (await ctx.get("/api/session")).json();
  return s as { personId: string; personState: string; csrfToken: string; role: string };
}

/** Opens the event stream with this cookie and resolves with the time it ends (or "open" after `ms`). */
function streamEnd(cookie: string, ms: number): Promise<number | "open"> {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port: Number(PORT), path: "/api/events", headers: { cookie } }, (res) => {
      if (res.statusCode !== 200) { resolve(Date.now()); return; }
      res.on("data", () => {});
      res.on("end", () => resolve(Date.now()));
      res.on("close", () => resolve(Date.now()));
    });
    req.on("error", () => resolve(Date.now()));
    setTimeout(() => { req.destroy(); resolve("open"); }, ms);
  });
}

const cookieOf = async (ctx: APIRequestContext) => (await ctx.storageState()).cookies.filter((c) => c.name === "sid").map((c) => `sid=${c.value}`).join("; ");

test.describe("L2.2 people and sessions, scenario 12", () => {
  test.describe.configure({ mode: "serial" });

  test("sign-in methods are open and reveal only whether Google is set up", async ({ request }) => {
    test.fail(true, PENDING);
    const r = await request.get("/api/auth/methods");
    expect(r.status()).toBe(200);
    expect(await r.json()).toEqual({ google: false });
  });

  test("a new person starts pending: only their session and sign-out, everything else 403 pending", async ({ playwright }) => {
    test.fail(true, PENDING);
    const ctx = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
    const me = await signInAsPerson(ctx, `pending-${Date.now()}@example.com`);
    expect(me).toMatchObject({ role: "member", personState: "pending" });
    for (const route of ["/api/agents", "/api/conversations", "/api/events", "/api/people"]) {
      const r = await ctx.get(route);
      expect([route, r.status(), await r.json().catch(() => null)]).toEqual([route, 403, { error: "pending" }]);
    }
    expect((await ctx.get("/api/auth/methods")).status()).toBe(200);
    expect((await ctx.post("/api/session/logout", { headers: { [CSRF]: me.csrfToken } })).status()).toBe(204);
    await ctx.dispose();
  });

  test("the owner sees people, approves one, and cannot change their own record", async ({ request, playwright }) => {
    test.fail(true, PENDING);
    const owner = await signInAsOwner(request);
    const ctx = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
    const email = `approve-${Date.now()}@example.com`;
    const me = await signInAsPerson(ctx, email);
    const people = (await (await request.get("/api/people")).json()).people as Array<{ id: string; email: string; state: string }>;
    expect(people.find((p) => p.id === me.personId)).toMatchObject({ email, state: "pending" });
    const ok = await request.patch(`/api/people/${me.personId}`, { data: { state: "approved" }, headers: { [CSRF]: owner.csrfToken } });
    expect(ok.status()).toBe(200);
    expect((await (await ctx.get("/api/session")).json()).personState).toBe("approved");
    const self = await request.patch(`/api/people/${owner.personId}`, { data: { state: "disabled" }, headers: { [CSRF]: owner.csrfToken } });
    expect([self.status(), await self.json()]).toEqual([409, { error: "owner_record" }]);
    const role = await request.patch(`/api/people/${me.personId}`, { data: { state: "approved", role: "owner" }, headers: { [CSRF]: owner.csrfToken } });
    expect(role.status()).toBe(400);
    const ghost = await request.patch("/api/people/nobody", { data: { state: "approved" }, headers: { [CSRF]: owner.csrfToken } });
    expect([ghost.status(), await ghost.json()]).toEqual([404, { error: "not_found" }]);
    await ctx.dispose();
  });

  test("scenario 12: disabling a member ends their live stream within 5 seconds and signs them out", async ({ request, playwright }) => {
    test.fail(true, PENDING);
    const owner = await signInAsOwner(request);
    const ctx = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
    const me = await signInAsPerson(ctx, `disable-${Date.now()}@example.com`);
    await request.patch(`/api/people/${me.personId}`, { data: { state: "approved" }, headers: { [CSRF]: owner.csrfToken } });
    const cookie = await cookieOf(ctx);
    const ended = streamEnd(cookie, 8000);
    await new Promise((r) => setTimeout(r, 500));
    const at = Date.now();
    expect((await request.patch(`/api/people/${me.personId}`, { data: { state: "disabled" }, headers: { [CSRF]: owner.csrfToken } })).status()).toBe(200);
    const end = await ended;
    expect(end, "the stream was cut").not.toBe("open");
    expect((end as number) - at).toBeLessThan(5000);
    expect((await ctx.get("/api/session")).status()).toBe(401);
    const again = await ctx.post("/api/test/login", { data: { as: "person", email: "x" }, headers: { authorization: `Bearer ${serviceToken()}` } });
    expect(again.status()).toBeLessThan(500);
    await ctx.dispose();
  });

  test("the owner lists sessions and revokes one; its stream ends within 5 seconds", async ({ request, playwright }) => {
    test.fail(true, PENDING);
    const owner = await signInAsOwner(request);
    const ctx = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
    const me = await signInAsPerson(ctx, `revoke-${Date.now()}@example.com`);
    await request.patch(`/api/people/${me.personId}`, { data: { state: "approved" }, headers: { [CSRF]: owner.csrfToken } });
    const list = (await (await request.get("/api/sessions")).json()).sessions as Array<{ id: string; personId: string; current: boolean }>;
    expect(list.filter((s) => s.current)).toHaveLength(1);
    const theirs = list.find((s) => s.personId === me.personId)!;
    expect(theirs.id).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(JSON.stringify(list)).not.toContain((await cookieOf(ctx)).slice(4));
    const ended = streamEnd(await cookieOf(ctx), 8000);
    await new Promise((r) => setTimeout(r, 500));
    const at = Date.now();
    expect((await request.post(`/api/sessions/${theirs.id}/revoke`, { headers: { [CSRF]: owner.csrfToken } })).status()).toBe(204);
    const end = await ended;
    expect(end).not.toBe("open");
    expect((end as number) - at).toBeLessThan(5000);
    expect((await ctx.get("/api/session")).status()).toBe(401);
    await ctx.dispose();
  });
});
