import { expect, test, type APIRequestContext } from "@playwright/test";
import { CSRF, PORT, serviceToken, signInAsOwner } from "./helpers";

// R, per-agent CPU, memory and model after hire (D36 rule 4, spec 02.4; QA's failing cases, written before the code).
// Contract assumed: PUT /api/agents/:id/resources {cpus?, memoryMb?, model?} (closed body, at least one field; whole cores,
// memory a whole number of GB in MB), GET /api/resources {cpus, memoryMb, presets} from the engine, GET /api/models
// {models: string[]} (server allowlist). Owner only, CSRF, a session that passed 2FA; every real change audited as
// agent.resources (from -> to). The docker update argument checks (an argument list, --memory-swap equal to --memory) are
// server unit tests on DockerRuntime.setLimits, not e2e. Remove the test.fail lines in the commit that lands R.
const PENDING = "R (resources and model) not on main yet";

const uniq = () => Math.random().toString(36).slice(2, 10);
let csrf = "";

async function agent(r: APIRequestContext) {
  const res = await r.post("/api/agents", { data: { name: `Res${uniq()}`, providerId: "fake" }, headers: { [CSRF]: csrf } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as { id: string; name: string; dmId: string };
}
const put = (r: APIRequestContext, id: string, data: unknown, headers: Record<string, string> = { [CSRF]: csrf }) =>
  r.put(`/api/agents/${id}/resources`, { data: data as object, headers });
const view = async (r: APIRequestContext, id: string) =>
  ((await (await r.get("/api/agents")).json()).agents as Array<{ id: string; resources?: { cpus: number; memoryMb: number }; model?: string }>).find((a) => a.id === id);
const auditRows = async (r: APIRequestContext, id: string) =>
  ((await (await r.get("/api/audit?kind=agent.resources&limit=500")).json()).entries as Array<{ agentId?: string; detail: string }>).filter((e) => e.agentId === id);

test.describe("R: resources and model per agent", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeEach(async ({ request }) => { csrf = (await signInAsOwner(request)).csrfToken; });

  test("only the owner, with CSRF: a member, a missing token, an unknown or laid-off agent are refused", async ({ request, playwright }) => {
    test.fail(true, PENDING);
    const a = await agent(request);
    expect((await put(request, a.id, { cpus: 1 }, {})).status()).toBe(403);
    const ctx = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
    const login = await ctx.post("/api/test/login", { data: { as: "person", email: `res-${uniq()}@example.com` }, headers: { authorization: `Bearer ${serviceToken()}` } });
    expect(login.status()).toBe(200);
    const m = await (await ctx.get("/api/session")).json();
    expect([401, 403]).toContain((await ctx.put(`/api/agents/${a.id}/resources`, { data: { cpus: 1 }, headers: { [CSRF]: m.csrfToken } })).status());
    expect([401, 403]).toContain((await ctx.get("/api/resources")).status());
    expect([401, 403]).toContain((await ctx.get("/api/models")).status());
    await ctx.dispose();
    expect((await put(request, "no-such-agent", { cpus: 1 })).status()).toBe(404);
    expect((await request.post(`/api/agents/${a.id}/layoff`, { data: { confirm: a.name }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    expect((await put(request, a.id, { cpus: 1 })).status()).toBe(404);
  });

  test("GET /api/resources reports the engine's totals and the presets; GET /api/models is a non-empty allowlist", async ({ request }) => {
    test.fail(true, PENDING);
    const res = await (await request.get("/api/resources")).json();
    expect(Number.isInteger(res.cpus) && res.cpus >= 1).toBe(true);
    expect(Number.isInteger(res.memoryMb) && res.memoryMb >= 1024).toBe(true);
    expect(Array.isArray(res.presets) && res.presets.length > 0).toBe(true);
    const models = (await (await request.get("/api/models")).json()).models as string[];
    expect(models.length).toBeGreaterThan(0);
    for (const m of models) expect(m).toMatch(/^[a-z0-9][a-z0-9._-]*$/i);
  });

  test("the body is closed and checked: bad shapes, units and bounds get 400 and change nothing", async ({ request }) => {
    test.fail(true, PENDING);
    const a = await agent(request);
    const before = await view(request, a.id);
    const host = await (await request.get("/api/resources")).json();
    const bad: unknown[] = [
      {}, { cpus: 1, extra: true }, { memoryGb: 2 },
      { cpus: 1.5 }, { cpus: 0 }, { cpus: -1 }, { cpus: "2" }, { cpus: 1e9 }, { cpus: host.cpus + 1 },
      { memoryMb: 1500 }, { memoryMb: 0 }, { memoryMb: -1024 }, { memoryMb: "2048" }, { memoryMb: host.memoryMb + 1024 },
    ];
    for (const b of bad) expect((await put(request, a.id, b)).status(), JSON.stringify(b)).toBe(400);
    expect((await request.put(`/api/agents/${a.id}/resources`, { data: "{\"cpus\":NaN}", headers: { [CSRF]: csrf, "content-type": "application/json" } })).status()).toBe(400);
    expect(await view(request, a.id)).toEqual(before);
    expect(await auditRows(request, a.id)).toEqual([]);
  });

  test("a model outside the allowlist is refused, including shell and flag text", async ({ request }) => {
    test.fail(true, PENDING);
    const a = await agent(request);
    const models = (await (await request.get("/api/models")).json()).models as string[];
    for (const m of ["sonnet; id", "--dangerously-skip-permissions", "-h", "", ` ${models[0]} `, `${models[0]}\n`, "$(id)"]) {
      expect((await put(request, a.id, { model: m })).status(), JSON.stringify(m)).toBe(400);
    }
    expect((await view(request, a.id))?.model).not.toContain(";");
  });

  test("a real change shows in GET /api/agents, is audited once from -> to, and a repeat writes no row", async ({ request }) => {
    test.fail(true, PENDING);
    const a = await agent(request);
    const models = (await (await request.get("/api/models")).json()).models as string[];
    const r1 = await put(request, a.id, { cpus: 1, memoryMb: 2048, model: models[0] });
    expect(r1.status(), await r1.text()).toBe(200);
    expect(await view(request, a.id)).toMatchObject({ resources: { cpus: 1, memoryMb: 2048 }, model: models[0] });
    expect((await auditRows(request, a.id)).length).toBe(1);
    expect((await auditRows(request, a.id))[0]!.detail).toMatch(/->/);
    expect((await put(request, a.id, { cpus: 1, memoryMb: 2048, model: models[0] })).status()).toBe(200);
    expect((await auditRows(request, a.id)).length).toBe(1);
  });

  test("web access on and memory under 4 GB: the change succeeds with a warning, it is not refused", async ({ request }) => {
    test.fail(true, PENDING);
    const a = await agent(request);
    expect((await request.patch(`/api/agents/${a.id}`, { data: { web: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    const r = await put(request, a.id, { memoryMb: 2048 });
    expect(r.status()).toBe(200);
    expect(JSON.stringify(await r.json())).toMatch(/warning/i);
  });
});
