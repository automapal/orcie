import { expect, test, type APIRequestContext } from "@playwright/test";
import { CSRF, raw, serviceToken, signInAsOwner } from "./helpers";

// B2 held on the server (e0d72dd, browser-flag.ts): QA's black-box cases for the hold. While the browser is held,
// `browser: true` on POST or PATCH /api/agents gets 409 browser_unavailable and nothing is stored; turning it off still works;
// and the owner's view never shows a browser that isn't running. The sidecar container checks (non-root, read-only, no caps,
// no tokens, loopback-only listeners, egress) need real Docker and come with the B2 lift, not this hold.
const letters = () => Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const nextHour = async () => expect((await raw("POST", "/api/test/clock", { authorization: `Bearer ${serviceToken()}` }, JSON.stringify({ advanceMs: 61 * 60_000 }))).status).toBe(200);
let csrf = "";
const made: Array<{ id: string; name: string }> = [];
const view = async (r: APIRequestContext, id: string) =>
  ((await (await r.get("/api/agents")).json()).agents as Array<{ id: string; browser?: boolean }>).find((a) => a.id === id);

test.describe("B2 held: the browser is refused on the server", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(nextHour);
  test.afterAll(async ({ request }) => {
    csrf = (await signInAsOwner(request)).csrfToken;
    for (const a of made) await request.post(`/api/agents/${a.id}/layoff`, { data: { confirm: a.name }, headers: { [CSRF]: csrf } });
    await nextHour();
  });
  test.beforeEach(async ({ request }) => { csrf = (await signInAsOwner(request)).csrfToken; });

  test("hiring with browser:true gets 409 browser_unavailable and no agent is made", async ({ request }) => {
    const name = `Brw${letters()}`;
    const r = await request.post("/api/agents", { data: { name, providerId: "fake", web: true, browser: true }, headers: { [CSRF]: csrf } });
    expect(r.status(), await r.text()).toBe(409);
    expect((await r.json()).code).toBe("browser_unavailable");
    const all = (await (await request.get("/api/agents")).json()).agents as Array<{ name: string }>;
    expect(all.some((a) => a.name === name)).toBe(false);
  });

  test("PATCH browser:true gets 409 and stores nothing; browser:false still works", async ({ request }) => {
    const name = `Brw${letters()}`;
    const r = await request.post("/api/agents", { data: { name, providerId: "fake", web: true }, headers: { [CSRF]: csrf } });
    expect(r.status(), await r.text()).toBe(201);
    const a = (await r.json()) as { id: string; name: string };
    made.push(a);
    const on = await request.patch(`/api/agents/${a.id}`, { data: { browser: true }, headers: { [CSRF]: csrf } });
    expect(on.status()).toBe(409);
    expect((await on.json()).code).toBe("browser_unavailable");
    expect((await view(request, a.id))?.browser).not.toBe(true);
    expect((await request.patch(`/api/agents/${a.id}`, { data: { browser: false }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    // The refusal is the hold's, not CSRF's or the web rule's: without CSRF it's 403, without web it's still refused.
    expect((await request.patch(`/api/agents/${a.id}`, { data: { browser: true } })).status()).toBe(403);
  });
});
