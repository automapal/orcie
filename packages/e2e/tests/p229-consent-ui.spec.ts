import { expect, test, type APIRequestContext, type Page, type Route } from "@playwright/test";
import { CSRF, ECHO_DM, signInAsOwner } from "./helpers";

// #229: a connected service agent is added only after the owner allows it (its DM when it is added, a room when it joins), the
// dialog names the service its messages go to, and its posts carry the "untrusted reply" mark. At 1280 and 390, in English and
// 简体中文. Against the real server's slice 1 routes (be #647): POST /api/connectors, /signin, rooms' connectorConsent and the
// members' consent, with the consents read back from the audit log. Nothing is stubbed except one thing: the e2e server can't
// get a reply from a connected agent (the connector refuses loopback and private addresses by design, and dev:local has no
// fake service), so step 4 dresses "echo" as connected in GET /api/agents to check the mark on a real reply. The server's
// own tests cover that a connector's replies are tainted. Author: automapal-orcie-fe-3.

const SERVICE = "Example Agents";
const URL_ = "https://agent.example.com/v1";
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");

interface Audit { kind: string; agentId?: string; conversationId?: string }
const consents = async (req: APIRequestContext, agentId: string) => {
  const r = await req.get("/api/audit?kind=connector.consent&limit=500");
  expect(r.status()).toBe(200);
  return ((await r.json()) as { entries: Audit[] }).entries.filter((e) => e.agentId === agentId).map((e) => e.conversationId);
};
const agentNamed = async (req: APIRequestContext, name: string) => {
  const r = await req.get("/api/agents");
  const a = ((await r.json()) as { agents: { id: string; name: string; connector?: { service: string; status: string } }[] }).agents.find((x) => x.name === name);
  expect(a, `agent ${name}`).toBeDefined();
  return a!;
};

/** Records what the page sends to the consent routes, and lets it through to the real server unchanged. */
async function watch(page: Page) {
  const sent = { connect: [] as unknown[], signin: [] as unknown[], rooms: [] as unknown[], members: [] as unknown[] };
  const seen = (list: unknown[]) => async (route: Route) => {
    if (route.request().method() === "POST") list.push(route.request().postDataJSON());
    return route.continue();
  };
  await page.route((u) => u.pathname === "/api/connectors", seen(sent.connect));
  await page.route((u) => /^\/api\/connectors\/[^/]+\/signin$/.test(u.pathname), seen(sent.signin));
  await page.route((u) => u.pathname === "/api/rooms", seen(sent.rooms));
  await page.route((u) => /^\/api\/rooms\/[^/]+\/members$/.test(u.pathname), seen(sent.members));
  return sent;
}

async function consent(page: Page, where: "dm" | "room", zh: boolean, shot: string, info: import("@playwright/test").TestInfo) {
  const dlg = page.getByRole("alertdialog");
  await expect(dlg).toBeVisible();
  await expect(dlg).toHaveAttribute("data-where", where);
  await expect(dlg).toContainText(SERVICE);
  await expect(page.getByTestId("connector-consent-no")).toBeFocused();
  if (zh) await expect(dlg).not.toContainText(/Allow|Cancel|untrusted|Continue/);
  // The dialog fits the screen: both buttons visible without scrolling sideways.
  for (const id of ["connector-consent-no", "connector-consent-yes"]) await expect(page.getByTestId(id)).toBeInViewport();
  // #229 sweep: both are a 44px tap target at every width (they were 40px at 1280). [automapal-orcie-frontend]
  for (const id of ["connector-consent-no", "connector-consent-yes"]) expect((await page.getByTestId(id).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await info.attach(shot, { body: await page.screenshot(), contentType: "image/png" });
}

test("the server refuses a connected agent without consent, and records each consent", async ({ request }) => {
  const s = await signInAsOwner(request);
  const h = { [CSRF]: s.csrfToken };
  const name = `Probe ${letters()}`;
  expect((await request.post("/api/connectors", { data: { name, service: SERVICE, url: URL_ }, headers: h })).status()).toBe(409);
  const add = await request.post("/api/connectors", { data: { name, service: SERVICE, url: URL_, consent: true }, headers: h });
  expect(add.status()).toBe(201);
  const agent = ((await add.json()) as { agent: { id: string; dmId?: string; connector?: { status: string } } }).agent;
  expect(agent.connector).toEqual({ service: SERVICE, status: "login expired" });
  expect((await request.post("/api/connectors", { data: { name, service: SERVICE, url: URL_, consent: true }, headers: h })).status()).toBe(409);
  try {
    const title = `api ${letters()}`;
    const bare = await request.post("/api/rooms", { data: { title, agentIds: [agent.id] }, headers: h });
    expect(bare.status()).toBe(409);
    expect(((await bare.json()) as { code?: string }).code).toBe("consent_required");
    const empty = await request.post("/api/rooms", { data: { title: `${title} b`, agentIds: [] }, headers: h });
    expect(empty.status()).toBe(201);
    const room = ((await empty.json()) as { room?: { id: string }; id?: string });
    const roomId = room.room?.id ?? room.id!;
    const noConsent = await request.post(`/api/rooms/${roomId}/members`, { data: { agentId: agent.id }, headers: h });
    expect(noConsent.status()).toBe(409);
    expect(await consents(request, agent.id)).not.toContain(roomId);
    expect((await request.post(`/api/rooms/${roomId}/members`, { data: { agentId: agent.id, consent: true }, headers: h })).status()).toBeLessThan(300);
    expect(await consents(request, agent.id)).toContain(roomId);
    const signin = await request.post(`/api/connectors/${agent.id}/signin`, { data: { token: "sk-api-secret" }, headers: h });
    expect(signin.status()).toBe(200);
    expect(JSON.stringify(await signin.json())).not.toContain("sk-api-secret");
    expect((await agentNamed(request, name)).connector).toEqual({ service: SERVICE, status: "connected" });
  } finally {
    await request.delete(`/api/connectors/${agent.id}`, { headers: h });
  }
});

for (const [locale, width, height] of [["en", 1280, 800], ["en", 390, 844], ["zh-CN", 1280, 800], ["zh-CN", 390, 844]] as const) {
  const zh = locale === "zh-CN";
  test(`connected agent consent and untrusted mark at ${locale} ${width}`, async ({ page }, info) => {
    const s = await signInAsOwner(page.request);
    const h = { [CSRF]: s.csrfToken };
    await page.setViewportSize({ width, height });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    const sent = await watch(page);
    const name = `Acme ${letters()}`;

    // 1. Connecting asks about the DM first; Escape sends nothing, Allow adds it with consent and signs in with the token.
    await page.goto("/settings/safety");
    await page.getByTestId("connect-name").fill(name);
    await page.getByTestId("connect-service").fill(SERVICE);
    await page.getByTestId("connect-endpoint").fill(URL_);
    await page.getByTestId("connect-credential").fill("sk-e2e-secret");
    await page.getByTestId("connect-submit").click();
    await consent(page, "dm", zh, `dm-${locale}-${width}`, info);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.getByTestId("connect-submit")).toBeFocused(); // focus goes back where it was
    expect(sent.connect).toHaveLength(0);
    // #94: the 简体中文 and 390 variants check the dialog's text and layout, then the mark (step 4); the room flows run once,
    // in English at 1280. [automapal-orcie-frontend]
    const full = !zh && width === 1280;
    if (full) {
      await page.getByTestId("connect-submit").click();
      await page.getByTestId("connector-consent-yes").click();
      const card = page.getByTestId("connector-card").filter({ hasText: name });
      await expect(card.getByTestId("connector-status")).toHaveText(zh ? "已连接" : "connected");
      await expect(card).toContainText(SERVICE);
      expect(sent.connect).toEqual([{ name, service: SERVICE, url: URL_, consent: true }]);
      expect(sent.signin).toEqual([{ token: "sk-e2e-secret" }]);
      await expect(page.getByTestId("connect-credential")).toHaveValue("");
      await expect(page.locator("body")).not.toContainText("sk-e2e-secret");
      const agent = await agentNamed(page.request, name);
      expect(agent.connector).toEqual({ service: SERVICE, status: "connected" });

      try {
        // 2. A new room with the connected agent asks about that room; Cancel creates nothing, Allow creates it with consent.
        const title = `svc ${letters()}`;
        await page.goto("/");
        await page.getByTestId("new-room").click();
        await page.getByTestId("room-title").fill(title);
        await page.getByRole("checkbox", { name, exact: true }).check();
        await page.getByTestId("room-create").click();
        await consent(page, "room", zh, `room-create-${locale}-${width}`, info);
        await expect(page.getByRole("alertdialog")).toContainText(title);
        await page.getByTestId("connector-consent-no").click();
        expect(sent.rooms).toHaveLength(0);
        await page.getByTestId("room-create").click();
        await page.getByTestId("connector-consent-yes").click();
        await expect(page.getByTestId("room-agents")).toBeVisible();
        expect(sent.rooms).toEqual([expect.objectContaining({ title, agentIds: [agent.id], connectorConsent: [agent.id] })]);
        const roomId = new URL(page.url()).pathname.split("/").pop()!;
        await expect.poll(() => consents(page.request, agent.id)).toContain(roomId);

        // 3. Adding it again from the Agents list asks too; Cancel keeps the list open and adds nothing, Allow adds it.
        await page.getByTestId("room-agents").click();
        const box = page.getByTestId("room-agents-menu").getByRole("checkbox", { name, exact: true });
        await box.uncheck();
        await expect(box).not.toBeChecked();
        await box.click();
        await consent(page, "room", zh, `room-add-${locale}-${width}`, info);
        await page.getByTestId("connector-consent-no").click();
        await expect(page.getByTestId("room-agents-menu")).toBeVisible();
        await expect(box).not.toBeChecked();
        expect(sent.members).toHaveLength(0);
        await box.click();
        await page.getByTestId("connector-consent-yes").click();
        await expect(box).toBeChecked();
        expect(sent.members).toEqual([{ agentId: agent.id, consent: true }]);
        await expect.poll(async () => (await consents(page.request, agent.id)).filter((c) => c === roomId).length).toBe(2);
      } finally {
        await page.request.delete(`/api/connectors/${agent.id}`, { headers: h });
      }
    }

    // 4. Its replies carry the untrusted mark, in the owner's own words (echo dressed as connected: see the header).
    await page.route((u) => u.pathname === "/api/agents" && u.search === "", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const body = (await (await route.fetch()).json()) as { agents: { id: string }[] };
      return json(route, { ...body, agents: body.agents.map((a) => (a.id === "echo" ? { ...a, kind: "connected", connector: { service: SERVICE, status: "connected" } } : a)) });
    });
    const text = `hello ${letters()}`;
    await page.request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text, clientMessageId: `p229-${letters()}` }, headers: h });
    await page.goto(`/c/${ECHO_DM}`);
    const reply = page.getByTestId("message").filter({ hasText: `echo: ${text}` });
    await expect(reply.getByTestId("connected-untrusted")).toHaveText(zh ? /不可信/ : "untrusted reply", { timeout: 20_000 });
    await expect(page.getByTestId("message").filter({ hasText: text }).first().getByTestId("connected-untrusted")).toHaveCount(0);
    await info.attach(`mark-${locale}-${width}`, { body: await page.screenshot(), contentType: "image/png" });
  });
}
