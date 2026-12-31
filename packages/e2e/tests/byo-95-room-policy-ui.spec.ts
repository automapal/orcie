import http from "node:http";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// [automapal-orcie-fe-3] byo-agents §9.5: the owner sets a room's max rounds in Room settings → Policy, and the room holds after
// that many agent-only turns (one system line saying it waits for a person). Two bring-your-own agents drive the turns through
// their own listener (port from GET /api/external), so no model runs.
const letters = () => Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const HELD = "The room is waiting for a person:";
type Ext = { agent: { id: string; name: string }; token: string };

function x(port: number, path: string, token: string, body: unknown): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: "127.0.0.1", port, method: "POST", path, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } }, (res) => {
      let s = ""; res.on("data", (c) => (s += c)); res.on("end", () => { let b: unknown = s; try { b = JSON.parse(s); } catch { /* text */ } resolve({ status: res.statusCode ?? 0, body: b }); });
    });
    req.on("error", reject); req.write(data); req.end();
  });
}

let csrf = "";
const hired: Ext[] = [];
async function hire(r: APIRequestContext): Promise<Ext> {
  const res = await r.post("/api/agents/external", { data: { name: `Pol${letters()}` }, headers: { [CSRF]: csrf } });
  expect(res.status(), await res.text()).toBe(201);
  const h = (await res.json()) as Ext;
  hired.push(h);
  expect((await r.patch(`/api/agents/${h.agent.id}`, { data: { sharedRooms: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
  return h;
}

test.afterAll(async ({ request }) => {
  csrf = (await signInAsOwner(request)).csrfToken;
  for (const h of hired) await request.post(`/api/agents/${h.agent.id}/layoff`, { data: { confirm: h.agent.name }, headers: { [CSRF]: csrf } });
});

test("set max rounds in Room settings → Policy, then the room holds after one agent-only turn", async ({ page }) => {
  csrf = (await signInAsOwner(page.request)).csrfToken;
  const r = page.request;
  const a = await hire(r), b = await hire(r);
  const port = ((await (await r.get("/api/external")).json()).listener as { port: number }).port;
  const made = await r.post("/api/rooms", { data: { title: `policy-${letters()}`, agentIds: [a.agent.id, b.agent.id] }, headers: { [CSRF]: csrf } });
  expect(made.status(), await made.text()).toBe(201);
  const room = ((await made.json()) as { id: string }).id;

  await page.goto(`/c/${room}`);
  await page.getByTestId("room-menu").click();
  await expect(page.getByTestId("room-menu-panel")).toBeVisible();
  await page.getByTestId("room-policy-toggle").click();
  await expect(page.getByTestId("room-policy-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("room-policy-assign-hint")).toHaveText("With a list, an owner can start work only when listed too.");
  await expect(page.getByTestId("room-policy-save")).toBeDisabled();
  await page.getByTestId("room-policy-no-limit").uncheck();
  await page.getByTestId("room-policy-rounds").fill("1");
  await page.getByTestId("room-policy-save").click();
  await expect(page.getByTestId("room-policy-status")).toHaveText("Policy saved.");
  await expect(page.getByTestId("room-policy-error")).toHaveCount(0);
  await expect.poll(async () => ((await (await r.get("/api/conversations")).json()).conversations as Array<{ id: string; policy?: unknown }>)
    .find((c) => c.id === room)?.policy).toEqual({ maxRounds: 1 });

  const say = await r.post(`/api/conversations/${room}/messages`, { data: { text: `@${b.agent.name} go`, clientMessageId: `p-${letters()}` }, headers: { [CSRF]: csrf } });
  expect(say.status()).toBeLessThan(300);
  // A reads the owner's post, so only what B posts next is new for it; B answers naming A: one agent-only turn.
  const ca = await x(port, "/x/v1/claim", a.token, { conversationId: room });
  expect(ca.status, JSON.stringify(ca.body)).toBe(200);
  expect((await x(port, "/x/v1/ack", a.token, { conversationId: room, claimId: ca.body.claimId })).status).toBe(200);
  const cb = await x(port, "/x/v1/claim", b.token, { conversationId: room });
  expect(cb.status, JSON.stringify(cb.body)).toBe(200);
  const reply = await x(port, "/x/v1/reply", b.token, { conversationId: room, text: `@${a.agent.name} over to you`, claimId: cb.body.claimId });
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);

  // One agent-only turn with maxRounds 1: the room says it waits for a person, in the chat the owner is looking at.
  await expect(page.getByText(HELD, { exact: false })).toHaveCount(1, { timeout: 15_000 });
  const all = (await (await r.get(`/api/conversations/${room}/messages`)).json()).messages as Array<{ senderRole: string; text: string }>;
  expect(all.filter((m) => m.senderRole === "system" && m.text.startsWith(HELD))).toHaveLength(1);
});
