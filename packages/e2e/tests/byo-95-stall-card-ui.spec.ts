import http from "node:http";
import { expect, test } from "@playwright/test";
import { CSRF, raw, serviceToken, signInAsOwner } from "./helpers";

// [automapal-orcie-fe-3] byo-agents §9.5 stall guard: a bring-your-own agent claims a room's work and then only renews. Once the
// server clock (POST /api/test/clock) is past the room's stallMinutes, the status card the owner is looking at says "no progress
// for N min"; a step clears it, and the reply drops the card. The agent talks to its own listener, so no model runs.
const letters = () => Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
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
const clock = async (advanceMs: number) =>
  expect((await raw("POST", "/api/test/clock", { authorization: `Bearer ${serviceToken()}` }, JSON.stringify({ advanceMs }))).status).toBe(200);

const hired: Ext[] = [];
test.afterAll(async ({ request }) => {
  const csrf = (await signInAsOwner(request)).csrfToken;
  for (const h of hired) await request.post(`/api/agents/${h.agent.id}/layoff`, { data: { confirm: h.agent.name }, headers: { [CSRF]: csrf } });
});

test("the status card says no progress for N min past stallMinutes, and a step clears it", async ({ page }) => {
  const csrf = (await signInAsOwner(page.request)).csrfToken;
  const r = page.request;
  const res = await r.post("/api/agents/external", { data: { name: `Stall${letters()}` }, headers: { [CSRF]: csrf } });
  expect(res.status(), await res.text()).toBe(201);
  const a = (await res.json()) as Ext;
  hired.push(a);
  expect((await r.patch(`/api/agents/${a.agent.id}`, { data: { sharedRooms: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
  const port = ((await (await r.get("/api/external")).json()).listener as { port: number }).port;
  const made = await r.post("/api/rooms", { data: { title: `stall-${letters()}`, agentIds: [a.agent.id] }, headers: { [CSRF]: csrf } });
  expect(made.status(), await made.text()).toBe(201);
  const room = ((await made.json()) as { id: string }).id;
  expect((await r.patch(`/api/rooms/${room}`, { data: { policy: { stallMinutes: 2 } }, headers: { [CSRF]: csrf } })).status()).toBe(200);

  await page.goto(`/c/${room}`);
  const say = await r.post(`/api/conversations/${room}/messages`, { data: { text: `@${a.agent.name} go`, clientMessageId: `s-${letters()}` }, headers: { [CSRF]: csrf } });
  expect(say.status()).toBeLessThan(300);
  const c = await x(port, "/x/v1/claim", a.token, { conversationId: room });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  const claimId = c.body.claimId as string;
  const working = async () => expect((await x(port, "/x/v1/working", a.token, { conversationId: room, on: true, claimId })).status).toBe(200);
  const card = page.getByTestId("room-external-card");
  const stalled = page.getByTestId("room-external-card-stalled");
  // A renewal puts the card up; the page's stream may open after the first one, which is not replayed, so renew until it shows.
  await expect(async () => { await working(); await expect(card).toBeVisible({ timeout: 2_000 }); }).toPass({ timeout: 20_000 });
  await expect(stalled).toHaveCount(0);

  // The agent only renews, minute by minute, until the server clock is past the room's two minutes.
  for (let i = 0; i < 3; i++) {
    await clock(60_000);
    await working();
  }
  // N counts from progressAt by the browser's clock, which /api/test/clock does not move, so only its shape is checked here
  // (the component test pins the number).
  await expect(stalled).toHaveText(/^no progress for \d+ min$/, { timeout: 15_000 });

  // A step clears it. #1631 gap 6 [automapal-orcie-fe-3]: the reply folds the card to done; its disclosure shows the step and
  // its publicNote, with the key in it redacted by the server.
  const key = "ghp_" + "b".repeat(36); // a fake key
  expect((await x(port, "/x/v1/progress", a.token, { conversationId: room, claimId, step: "reading", status: "done", ms: 1500, publicNote: `used ${key}` })).status).toBe(200);
  await expect(stalled).toHaveCount(0, { timeout: 15_000 });
  await expect(card).toBeVisible();
  const reply = await x(port, "/x/v1/reply", a.token, { conversationId: room, text: "done", claimId });
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  await expect(card).toHaveAttribute("data-state", "done", { timeout: 15_000 });
  await expect(page.getByTestId("room-external-card-state")).toHaveText("done");
  const fold = page.getByTestId("room-external-card-fold");
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId("room-external-card-steps")).toBeHidden();
  await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("room-external-card-note")).toHaveText("used [token:github]");
  await expect(page.getByTestId("room-external-cards")).not.toContainText(key);
  if (process.env.ORCIE_E2E_SHOTS) await page.screenshot({ path: `${process.env.ORCIE_E2E_SHOTS}/card-done.png` });
  // The next message drops the done card.
  expect((await r.post(`/api/conversations/${room}/messages`, { data: { text: "thanks", clientMessageId: `s-${letters()}` }, headers: { [CSRF]: csrf } })).status()).toBeLessThan(300);
  await expect(card).toHaveCount(0, { timeout: 15_000 });
});
