import http from "node:http";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { CSRF, PORT, serviceToken, signInAsOwner } from "./helpers";

// Test C from the step-2 real-Docker run on 54fc8d3: an approved member gets 404 on every agent browser route and on the
// live view's WebSocket upgrade, the same as the owner-only /api/audit. Until now only that manual run showed it. The suite's
// server has no containers, so the owner's answer on the same routes is 409 browser_off (or 426 for a plain GET of the live
// path): that proves the member's 404 comes from the role check, before the agent or its browser is looked at.

async function signInAsPerson(ctx: APIRequestContext, email: string) {
  const r = await ctx.post("/api/test/login", { data: { as: "person", email }, headers: { authorization: `Bearer ${serviceToken()}` } });
  expect(r.status(), await r.text()).toBe(200);
  return (await (await ctx.get("/api/session")).json()) as { personId: string; csrfToken: string; role: string };
}

const cookieOf = async (ctx: APIRequestContext) =>
  (await ctx.storageState()).cookies.filter((c) => c.name === "sid").map((c) => `sid=${c.value}`).join("; ");

/** A WebSocket upgrade to the live view with this cookie; the HTTP status it was refused with, or 101 if accepted. */
function upgrade(path: string, cookie: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const host = `127.0.0.1:${PORT}`;
    const req = http.request({
      host: "127.0.0.1", port: Number(PORT), path, headers: {
        host, origin: `http://${host}`, cookie, connection: "Upgrade", upgrade: "websocket",
        "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-protocol": "binary",
      },
    });
    req.on("upgrade", (_res, sock) => { sock.destroy(); resolve(101); });
    req.on("response", (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("timeout")));
    req.end();
  });
}

test("an approved member gets 404 on every agent browser route and on the live upgrade, like /api/audit", async ({ request, playwright }) => {
  const owner = await signInAsOwner(request);
  const agents = ((await (await request.get("/api/agents")).json()) as { agents: Array<{ id: string; kind: string }> }).agents;
  const id = agents.find((a) => a.kind === "container")?.id;
  expect(id, "a container agent to aim at").toBeTruthy();

  const ctx = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
  try {
    const me = await signInAsPerson(ctx, `member-browser-${Date.now()}@example.com`);
    expect((await request.patch(`/api/people/${me.personId}`, { data: { state: "approved" }, headers: { [CSRF]: owner.csrfToken } })).status()).toBe(200);
    const s = (await (await ctx.get("/api/session")).json()) as { csrfToken: string; role: string };
    expect(s.role).toBe("member");
    expect((await ctx.get("/api/conversations")).status(), "the member is approved and signed in").toBe(200);
    expect((await ctx.get("/api/audit")).status(), "the owner-only reference route").toBe(404);

    const routes: Array<[string, string, unknown?]> = [
      ["GET", `/api/agents/${id}/browser`],
      ["GET", `/api/agents/${id}/browser/screenshot`],
      ["GET", `/api/agents/${id}/browser/live`],
      ["POST", `/api/agents/${id}/browser/take`, {}],
      ["POST", `/api/agents/${id}/browser/release`, {}],
      ["POST", `/api/agents/${id}/browser/type`, { text: "hello" }],
      ["POST", `/api/agents/${id}/browser/restart`, {}],
    ];
    for (const [method, path, body] of routes) {
      const m = await ctx.fetch(path, { method, headers: { [CSRF]: s.csrfToken }, ...(body !== undefined ? { data: body } : {}) });
      expect(m.status(), `member ${method} ${path}`).toBe(404);
      const o = await request.fetch(path, { method, headers: { [CSRF]: owner.csrfToken }, ...(body !== undefined ? { data: body } : {}) });
      expect(o.status(), `owner ${method} ${path} gets past the role check`).not.toBe(404);
    }

    const live = `/api/agents/${id}/browser/live`;
    expect(await upgrade(live, await cookieOf(ctx)), "member live upgrade").toBe(404);
    expect(await upgrade(live, await cookieOf(request)), "owner live upgrade gets past the role check (no browser here)").toBe(409);
    expect(await upgrade(live, ""), "no session").toBe(401);
  } finally {
    await ctx.dispose();
  }
});
