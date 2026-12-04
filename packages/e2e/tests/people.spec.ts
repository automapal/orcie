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
  return { ...(s as { personId: string; personState: string; csrfToken: string; role: string }), email };
}

/** Opens the event stream with this cookie. `opened` says whether the server accepted it (200); `ended` resolves with the
 *  time it ends, or "open" after `ms`. A refused stream never counts as "cut": tests must check `opened` first. */
function stream(cookie: string, ms: number): { opened: Promise<boolean>; ended: Promise<number | "open"> } {
  let open!: (v: boolean) => void; const opened = new Promise<boolean>((r) => (open = r));
  const ended = new Promise<number | "open">((resolve) => {
    const req = http.get({ host: "127.0.0.1", port: Number(PORT), path: "/api/events", headers: { cookie } }, (res) => {
      open(res.statusCode === 200);
      res.on("data", () => {});
      res.on("end", () => resolve(Date.now()));
      res.on("close", () => resolve(Date.now()));
    });
    req.on("error", () => { open(false); resolve(Date.now()); });
    setTimeout(() => { req.destroy(); resolve("open"); }, ms);
  });
  return { opened, ended };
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
    const { opened, ended } = stream(cookie, 8000);
    expect(await opened, "the approved member's stream opened before the disable").toBe(true);
    await new Promise((r) => setTimeout(r, 500));
    const at = Date.now();
    expect((await request.patch(`/api/people/${me.personId}`, { data: { state: "disabled" }, headers: { [CSRF]: owner.csrfToken } })).status()).toBe(200);
    const end = await ended;
    expect(end, "the stream was cut").not.toBe("open");
    expect((end as number) - at).toBeLessThan(5000);
    expect((await ctx.get("/api/session")).status()).toBe(401);
    // Signing in again as the same person gets no usable session while they stay disabled.
    const again = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
    const relog = await again.post("/api/test/login", { data: { as: "person", email: me.email }, headers: { authorization: `Bearer ${serviceToken()}` } });
    if (relog.ok()) expect((await (await again.get("/api/session")).json()).personState).toBe("disabled");
    for (const route of ["/api/agents", "/api/events"]) expect((await again.get(route)).status(), route).toBeGreaterThanOrEqual(400);
    await again.dispose();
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
    const { opened, ended } = stream(await cookieOf(ctx), 8000);
    expect(await opened, "the member's stream opened before the revoke").toBe(true);
    await new Promise((r) => setTimeout(r, 500));
    const at = Date.now();
    expect((await request.post(`/api/sessions/${theirs.id}/revoke`, { headers: { [CSRF]: owner.csrfToken } })).status()).toBe(204);
    const end = await ended;
    expect(end).not.toBe("open");
    expect((end as number) - at).toBeLessThan(5000);
    expect((await ctx.get("/api/session")).status()).toBe(401);
    await ctx.dispose();
  });

  test("an approved member still gets no owner route: people, sessions, settings, approving or revoking", async ({ request, playwright }) => {
    test.fail(true, PENDING);
    const owner = await signInAsOwner(request);
    const ctx = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
    const me = await signInAsPerson(ctx, `member-${Date.now()}@example.com`);
    await request.patch(`/api/people/${me.personId}`, { data: { state: "approved" }, headers: { [CSRF]: owner.csrfToken } });
    const s = (await (await ctx.get("/api/session")).json()) as { csrfToken: string };
    const ownerSession = ((await (await request.get("/api/sessions")).json()).sessions as Array<{ id: string; current: boolean }>).find((x) => x.current)!;
    const tries: Array<[string, string, unknown?]> = [
      ["GET", "/api/people"], ["GET", "/api/sessions"], ["GET", "/api/settings/google"],
      ["PATCH", `/api/people/${me.personId}`, { state: "approved" }],
      ["POST", `/api/sessions/${ownerSession.id}/revoke`, {}],
      ["PUT", "/api/settings/google", { clientId: "x", clientSecret: "y" }],
    ];
    for (const [method, route, body] of tries) {
      const r = await ctx.fetch(route, { method, headers: { [CSRF]: s.csrfToken }, ...(body !== undefined ? { data: body } : {}) });
      expect([403, 404], `${method} ${route}`).toContain(r.status());
    }
    expect((await request.get("/api/session")).status(), "the owner is still signed in").toBe(200);
    await ctx.dispose();
  });
});
