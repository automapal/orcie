import { expect, test } from "@playwright/test";
import { CSRF, raw, serviceToken, signInAsOwner } from "./helpers";

// P0a (plan row P, owner's rule; contract providers.ts, 9efdcf1, 2151b3b; built in ebc7600): QA's black-box cases.
// The provider is chosen at the hire and fixed after it; a hire for a provider that isn't signed in is refused, on the owner's
// route and through HR's hire_agent; a body naming providerId is refused, never ignored. `model_not_for_provider` needs a second
// shipped provider with a built-in list (the e2e server runs the test provider, which has none), so it waits for P1.

interface Group { id: string; name: string; signedIn: boolean; models: string[]; defaultModel: string }
type Agent = { id: string; name: string; role?: string; providerId: string; model: string; dmId?: string };
const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));

let csrf = "";
const made: Agent[] = [];
test.beforeAll(async () => { expect((await control("POST", "/api/test/clock", { advanceMs: 61 * 60_000 })).status).toBe(200); });
test.beforeEach(async ({ request }) => {
  csrf = (await signInAsOwner(request)).csrfToken;
  expect((await control("POST", "/api/test/reset")).status).toBe(200);
});
test.afterAll(async ({ request }) => {
  csrf = (await signInAsOwner(request)).csrfToken;
  for (const a of made) await request.post(`/api/agents/${a.id}/layoff`, { data: { confirm: a.name }, headers: { [CSRF]: csrf } });
  await control("POST", "/api/test/clock", { advanceMs: 61 * 60_000 });
});

test("GET /api/models: grouped by provider, each with signedIn and its own default; owner only", async ({ request }) => {
  const r = await request.get("/api/models");
  expect(r.status()).toBe(200);
  const body = (await r.json()) as { providers: Group[]; models?: string[] };
  expect(body.providers.length).toBeGreaterThan(0);
  const seen = new Set<string>();
  for (const g of body.providers.filter((x) => x.id !== "local")) {
    expect(Object.keys(g).sort(), g.id).toEqual(["defaultModel", "id", "models", "name", "signedIn"]);
    expect(typeof g.signedIn).toBe("boolean");
    expect(g.models.length).toBeGreaterThan(0);
    expect(g.defaultModel).toBe(g.models[0]);
    for (const m of g.models) { expect(seen.has(m), `${m} is listed under two providers`).toBe(false); seen.add(m); }
  }
  expect(body.providers.map((g) => g.id)).toContain("claude");
  expect((await raw("GET", "/api/models")).status, "signed out").toBe(401);
});
